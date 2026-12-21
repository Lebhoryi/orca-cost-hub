#!/usr/bin/env node
/**
 * asar.mjs - dependency-free reader/writer for Electron's app.asar format.
 *
 * Layout (little endian), verified against Orca 1.4.312 (29152735 bytes):
 *
 *   u32 4                     marker / size of the next pickle size field
 *   u32 headerPickleSize      = 8 + pad4(jsonSize)
 *   u32 headerStringSize      = 4 + pad4(jsonSize)
 *   u32 jsonSize              exact JSON byte length
 *   jsonSize bytes            JSON directory header (UTF-8, no whitespace)
 *   pad4(jsonSize)-jsonSize   NUL padding
 *   data...                   concatenated contents of packed files
 *
 * Header JSON: {"files":{ name: <dir> | {"size":n,"offset":"n",...} }}
 *   <dir>      = {"files":{...}}
 *   file entry = {"size", "offset" (packed only, string!), "unpacked"?:true,
 *                 "executable"?:true, "integrity":{algorithm,hash,blockSize,blocks}}
 * Offsets are relative to the first data byte and are allocated in header order.
 *
 * CLI:
 *   node asar.mjs list   <app.asar> [--json] [--unpacked-dir <dir>]
 *   node asar.mjs unpack <app.asar> <outDir>
 *   node asar.mjs pack   <inDir> <app.asar>
 *   node asar.mjs hash   <app.asar>          (sha256 of the header JSON)
 *
 * `unpack` restores `unpacked:true` entries from the sibling directory
 * `<app.asar>.unpacked` (Electron convention) and records the original entry
 * order + flags in `<outDir>/.asar-meta.json`, which `pack` uses to rebuild a
 * byte-identical header (including per-file integrity hashes).
 *
 * `pack` does NOT rewrite `<app.asar>.unpacked`; callers patching the real app
 * copy the changed unpacked files into place themselves. Pass
 * `{ writeUnpacked: true }` to also materialise them next to the new archive.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const BLOCK_SIZE = 4 * 1024 * 1024;
const META_NAME = '.asar-meta.json';

const pad4 = (n) => (n + 3) & ~3;

function die(msg) {
  const err = new Error(msg);
  err.code = 'ASAR';
  throw err;
}

function readJsonHeader(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 16) die(`${asarPath}: too small to be an asar archive`);
    const prefix = Buffer.alloc(16);
    fs.readSync(fd, prefix, 0, 16, 0);
    const marker = prefix.readUInt32LE(0);
    const pickleSize = prefix.readUInt32LE(4);
    const stringSize = prefix.readUInt32LE(8);
    const jsonSize = prefix.readUInt32LE(12);
    if (marker !== 4) die(`${asarPath}: bad asar marker ${marker} (expected 4)`);
    const dataStart = 12 + stringSize;
    if (dataStart !== 16 + pad4(jsonSize)) {
      die(`${asarPath}: inconsistent header sizes (stringSize=${stringSize}, jsonSize=${jsonSize})`);
    }
    if (pickleSize !== dataStart - 8) {
      die(`${asarPath}: inconsistent pickle size (${pickleSize} != ${dataStart - 8})`);
    }
    if (jsonSize === 0 || 16 + jsonSize > size) die(`${asarPath}: truncated header`);
    const jsonBuf = Buffer.alloc(jsonSize);
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16);
    let header;
    try {
      header = JSON.parse(jsonBuf.toString('utf8'));
    } catch (err) {
      die(`${asarPath}: header is not valid JSON: ${err.message}`);
    }
    if (!header || typeof header !== 'object' || !header.files) {
      die(`${asarPath}: header has no "files" map`);
    }
    return { header, dataStart, jsonSize, jsonBuf, size };
  } finally {
    fs.closeSync(fd);
  }
}

/** Depth-first walk in header insertion order. */
function* walkHeader(header) {
  function* rec(node, prefix) {
    for (const [name, value] of Object.entries(node.files || {})) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (value && typeof value === 'object' && value.files) {
        yield { type: 'dir', path: rel, entry: value };
        yield* rec(value, rel);
      } else {
        yield { type: 'file', path: rel, entry: value };
      }
    }
  }
  yield* rec(header, '');
}

function integrityOf(buf) {
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  const blocks = [];
  for (let off = 0; off < buf.length; off += BLOCK_SIZE) {
    blocks.push(crypto.createHash('sha256').update(buf.subarray(off, off + BLOCK_SIZE)).digest('hex'));
  }
  if (blocks.length === 0) blocks.push(crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex'));
  return { algorithm: 'SHA256', hash, blockSize: BLOCK_SIZE, blocks };
}

/**
 * list(asarPath, {unpackedDir}) -> [{path,size,unpacked,executable,present?}]
 * When unpackedDir is given, `present` says whether an unpacked entry exists
 * on disk (some builds prune unpacked files but leave header entries).
 */
export function list(asarPath, opts = {}) {
  const { header } = readJsonHeader(asarPath);
  const out = [];
  for (const item of walkHeader(header)) {
    if (item.type === 'dir') continue;
    const e = item.entry;
    const row = {
      path: item.path,
      size: e.size,
      unpacked: e.unpacked === true,
      executable: e.executable === true,
    };
    if (opts.unpackedDir && row.unpacked) {
      row.present = fs.existsSync(path.join(opts.unpackedDir, ...item.path.split('/')));
    }
    out.push(row);
  }
  return out;
}

/**
 * unpack(asarPath, outDir) - extract packed AND unpacked files.
 * Unpacked files are copied from `<asarPath>.unpacked` (override with opts.unpackedDir).
 */
export function unpack(asarPath, outDir, opts = {}) {
  const unpackedDir = opts.unpackedDir || `${asarPath}.unpacked`;
  const { header, dataStart, jsonSize, size } = readJsonHeader(asarPath);
  const fd = fs.openSync(asarPath, 'r');
  const entries = [];
  try {
    for (const item of walkHeader(header)) {
      const dest = path.join(outDir, ...item.path.split('/'));
      if (item.type === 'dir') {
        fs.mkdirSync(dest, { recursive: true });
        entries.push({ path: item.path, type: 'dir' });
        continue;
      }
      const e = item.entry;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (e.unpacked === true) {
        const src = path.join(unpackedDir, ...item.path.split('/'));
        let st;
        try {
          st = fs.statSync(src);
        } catch {
          // Some packages ship header entries for unpacked files that were
          // pruned from app.asar.unpacked at build time. Keep the metadata in
          // the manifest so pack() can reproduce the header byte-for-byte.
          entries.push({
            path: item.path,
            type: 'file',
            unpacked: true,
            executable: e.executable === true,
            size: e.size,
            integrity: e.integrity,
            missing: true,
          });
          continue;
        }
        if (st.size !== e.size) {
          die(`unpack: size mismatch for unpacked ${src}: ${st.size} != ${e.size}`);
        }
        fs.copyFileSync(src, dest);
        if (e.executable) fs.chmodSync(dest, 0o755);
        entries.push({
          path: item.path,
          type: 'file',
          unpacked: true,
          executable: e.executable === true,
          size: e.size,
          integrity: e.integrity,
        });
      } else {
        const offset = Number(e.offset);
        if (!Number.isInteger(offset) || offset < 0 || dataStart + offset + e.size > size) {
          die(`unpack: bad offset for ${item.path}: ${e.offset}`);
        }
        const buf = Buffer.alloc(e.size);
        fs.readSync(fd, buf, 0, e.size, dataStart + offset);
        fs.writeFileSync(dest, buf);
        if (e.executable) fs.chmodSync(dest, 0o755);
        entries.push({
          path: item.path,
          type: 'file',
          unpacked: false,
          executable: e.executable === true,
          size: e.size,
          integrity: e.integrity,
        });
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  const meta = {
    format: 'orca-cost-hud/asar-meta@1',
    source: path.resolve(asarPath),
    headerJsonSize: jsonSize,
    entries,
  };
  fs.writeFileSync(path.join(outDir, META_NAME), JSON.stringify(meta, null, 2) + '\n');
  return entries;
}

/**
 * pack(inDir, asarPath, opts) - rebuild the archive.
 * Reads `<inDir>/.asar-meta.json` for entry order/flags. Unpacked entry bodies
 * are read from inDir but only written to `<asarPath>.unpacked` when
 * opts.writeUnpacked is true.
 */
export function pack(inDir, asarPath, opts = {}) {
  const metaPath = path.join(inDir, META_NAME);
  let entries;
  if (fs.existsSync(metaPath)) {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    entries = meta.entries;
    if (!Array.isArray(entries) || entries.length === 0) die(`${metaPath}: no entries`);
  } else {
    // Fallback: deterministic walk of whatever is on disk (dirs first, sorted).
    entries = [];
    const walk = (abs, rel) => {
      const names = fs.readdirSync(abs).filter((n) => n !== META_NAME).sort();
      for (const name of names) {
        const childAbs = path.join(abs, name);
        const childRel = rel ? `${rel}/${name}` : name;
        const st = fs.statSync(childAbs);
        if (st.isDirectory()) {
          entries.push({ path: childRel, type: 'dir' });
          walk(childAbs, childRel);
        } else if (st.isFile()) {
          entries.push({ path: childRel, type: 'file', unpacked: false, executable: (st.mode & 0o111) !== 0 });
        }
      }
    };
    walk(inDir, '');
  }

  // Rebuild the nested header in recorded order.
  const root = { files: {} };
  const dirByPath = new Map([['', root]]);
  const packedWrites = [];
  const unpackedWrites = [];
  let offset = 0;
  const jsonFiles = [];

  for (const item of entries) {
    const parts = item.path.split('/');
    const name = parts.pop();
    const parentPath = parts.join('/');
    const parent = dirByPath.get(parentPath);
    if (!parent) die(`pack: parent directory missing for ${item.path}`);
    if (item.type === 'dir') {
      const node = { files: {} };
      parent.files[name] = node;
      dirByPath.set(item.path, node);
      continue;
    }
    const abs = path.join(inDir, ...parts, name);
    let st;
    try {
      st = fs.statSync(abs);
    } catch {
      if (item.missing === true && item.size !== undefined && item.integrity) {
        const entry = { size: item.size, unpacked: true };
        if (item.executable === true) entry.executable = true;
        entry.integrity = item.integrity;
        parent.files[name] = entry;
        jsonFiles.push({ path: item.path, buf: null, entry, unpacked: true });
        continue;
      }
      die(`pack: missing file ${abs}`);
    }
    if (!st.isFile()) die(`pack: not a regular file: ${abs}`);
    const unpacked = item.unpacked === true;
    const entry = { size: st.size };
    if (unpacked) {
      entry.unpacked = true;
    } else {
      entry.offset = String(offset);
      offset += st.size;
    }
    if (item.executable === true) entry.executable = true;
    const buf = fs.readFileSync(abs);
    entry.integrity = integrityOf(buf);
    parent.files[name] = entry;
    jsonFiles.push({ path: item.path, buf, entry, unpacked });
    if (unpacked) unpackedWrites.push({ path: item.path, buf });
    else packedWrites.push({ path: item.path, buf });
  }

  const json = Buffer.from(JSON.stringify(root), 'utf8');
  const padded = pad4(json.length);
  const dataStart = 16 + padded;
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(dataStart - 8, 4);
  prefix.writeUInt32LE(dataStart - 12, 8);
  prefix.writeUInt32LE(json.length, 12);
  const padBuf = Buffer.alloc(padded - json.length);

  fs.mkdirSync(path.dirname(path.resolve(asarPath)), { recursive: true });
  const tmp = `${asarPath}.tmp-${process.pid}`;
  const out = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(out, prefix);
    fs.writeSync(out, json);
    if (padBuf.length) fs.writeSync(out, padBuf);
    for (const f of packedWrites) fs.writeSync(out, f.buf);
    fs.fsyncSync(out);
  } finally {
    fs.closeSync(out);
  }
  fs.renameSync(tmp, asarPath);

  if (opts.writeUnpacked) {
    const upDir = opts.unpackedDir || `${asarPath}.unpacked`;
    for (const f of unpackedWrites) {
      const dest = path.join(upDir, ...f.path.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.buf);
    }
  }
  return {
    asarPath,
    headerJsonSize: json.length,
    dataStart,
    files: jsonFiles.length,
    packed: packedWrites.length,
    unpacked: unpackedWrites.length,
    headerHash: crypto.createHash('sha256').update(json).digest('hex'),
  };
}

function main(argv) {
  process.stdout.on('error', (err) => {
    if (err && err.code === 'EPIPE') process.exit(0);
  });
  const [cmd, ...rest] = argv;
  if (cmd === 'list') {
    let args = rest.slice();
    let unpackedDir;
    const flag = args.findIndex((a) => a === '--unpacked-dir' || a.startsWith('--unpacked-dir='));
    if (flag >= 0) {
      if (args[flag].includes('=')) {
        unpackedDir = args[flag].split('=').slice(1).join('=');
        args = args.filter((_, i) => i !== flag);
      } else {
        unpackedDir = args[flag + 1];
        args = args.filter((_, i) => i !== flag && i !== flag + 1);
      }
    }
    const asarPath = args[0];
    if (!asarPath) die('usage: node asar.mjs list <app.asar> [--json]');
    const rows = list(asarPath, unpackedDir ? { unpackedDir } : {});
    if (args.includes('--json')) {
      process.stdout.write(JSON.stringify(rows, null, 2) + '\n');
    } else {
      for (const r of rows) {
        const kind = r.unpacked ? `unpacked${r.present === false ? '+missing-on-disk' : ''}` : 'packed';
        process.stdout.write(`${r.path}\t${r.size}\t${kind}${r.executable ? '\texecutable' : ''}\n`);
      }
    }
    return;
  }
  if (cmd === 'unpack') {
    let args = rest.slice();
    let unpackedDir;
    const flag = args.findIndex((a) => a === '--unpacked-dir' || a.startsWith('--unpacked-dir='));
    if (flag >= 0) {
      if (args[flag].includes('=')) {
        unpackedDir = args[flag].split('=').slice(1).join('=');
        args = args.filter((_, i) => i !== flag);
      } else {
        unpackedDir = args[flag + 1];
        args = args.filter((_, i) => i !== flag && i !== flag + 1);
      }
    }
    const [asarPath, outDir] = args;
    if (!asarPath || !outDir) die('usage: node asar.mjs unpack <app.asar> <outDir>');
    const rows = unpack(asarPath, outDir, unpackedDir ? { unpackedDir } : {});
    const written = rows.filter((r) => r.type === 'file' && !r.missing).length;
    const missing = rows.filter((r) => r.missing).length;
    process.stdout.write(`unpacked ${written} files into ${outDir}\n`);
    if (missing > 0) {
      process.stdout.write(
        `note: ${missing} header entries marked unpacked are missing from the .unpacked directory; ` +
          `their metadata was preserved for repacking (the app ships this way)\n`,
      );
    }
    return;
  }
  if (cmd === 'hash') {
    const asarPath = rest[0];
    if (!asarPath) die('usage: node asar.mjs hash <app.asar>');
    const { jsonBuf } = readJsonHeader(asarPath);
    process.stdout.write(`${crypto.createHash('sha256').update(jsonBuf).digest('hex')}\n`);
    return;
  }
  if (cmd === 'pack') {
    const [inDir, asarPath] = rest;
    if (!inDir || !asarPath) die('usage: node asar.mjs pack <inDir> <app.asar>');
    const r = pack(inDir, asarPath);
    process.stdout.write(`packed ${r.files} files (${r.packed} inline, ${r.unpacked} unpacked) -> ${asarPath}\n`);
    process.stdout.write(`header json ${r.headerJsonSize} bytes, sha256 ${r.headerHash}\n`);
    return;
  }
  die('usage: node asar.mjs <list|unpack|pack> ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`asar.mjs: ${err.message}\n`);
    process.exit(1);
  }
}
