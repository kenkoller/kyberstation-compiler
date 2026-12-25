// Runs one command of the compiler (clang or ld.lld) with files kept in memory.
// The compiler is a plain WASI program ("wasi_snapshot_preview1"); this is the
// part of the system it talks to. No threads, no network, no real files.
//
//   const { code, files, log } = run(module, ['clang', '-c', 'a.cpp', '-o', 'a.o'], { 'a.cpp': bytes });
//
// `module` is a compiled WebAssembly.Module, `files` maps paths to Uint8Array.
// What comes back holds only the files that are new or changed.

const DIRECTORY = 3;
const FILE = 4;
const E = { badf: 8, exist: 20, inval: 28, isdir: 31, noent: 44, nosys: 52, notdir: 54, notempty: 55, spipe: 70 };
const ALL_RIGHTS = 0xffffffffffffffffn;

class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

let inodes = 1n;
const directory = () => ({ type: DIRECTORY, ino: inodes++, entries: new Map() });
const file = (data = new Uint8Array(0)) => ({ type: FILE, ino: inodes++, data, size: data.length, changed: false });

const steps = (path) => {
  const out = [];
  for (const step of path.split('/')) {
    if (step === '..') out.pop();
    else if (step && step !== '.') out.push(step);
  }
  return out;
};

function treeOf(files) {
  const root = directory();
  for (const [path, data] of Object.entries(files)) {
    const way = steps(path);
    const name = way.pop();
    let at = root;
    for (const step of way) {
      if (!at.entries.has(step)) at.entries.set(step, directory());
      at = at.entries.get(step);
    }
    at.entries.set(name, file(data));
  }
  return root;
}

function changedFiles(node, path = '', out = {}) {
  for (const [name, entry] of node.entries) {
    if (entry.type === DIRECTORY) changedFiles(entry, `${path}${name}/`, out);
    else if (entry.changed) out[path + name] = entry.data.subarray(0, entry.size);
  }
  return out;
}

/** Doubling, so that many small writes don't copy the file every time. */
function makeRoom(node, size) {
  if (size > node.data.length || !node.changed) {
    const grown = new Uint8Array(Math.max(size, node.data.length * 2, 4096));
    grown.set(node.data.subarray(0, node.size));
    node.data = grown;
    node.changed = true;
  }
  if (size > node.size) node.size = size;
}

export function run(module, args, files = {}, { onOutput } = {}) {
  const root = treeOf(files);
  const text = new TextEncoder();
  const words = new TextDecoder();
  const argv = args.map((a) => text.encode(`${a}\0`));
  const open = [
    { stream: 'in' },
    { stream: 'out' },
    { stream: 'err' },
    { node: root, at: 0, preopened: true },
  ];
  let log = '';
  let memory;
  const view = () => new DataView(memory.buffer);
  const bytes = (at, length) => new Uint8Array(memory.buffer, at >>> 0, length >>> 0);
  const pathAt = (at, length) => words.decode(bytes(at, length));

  const find = (fd, path) => {
    let node = open[fd]?.node;
    if (path.startsWith('/')) node = root;
    for (const step of steps(path)) {
      if (node?.type !== DIRECTORY) return undefined;
      node = node.entries.get(step);
    }
    return node;
  };
  const parentOf = (fd, path) => {
    const way = steps(path);
    const name = way.pop();
    return { parent: find(fd, `${path.startsWith('/') ? '/' : ''}${way.join('/')}`), name };
  };

  const pieces = (iovs, count) => {
    const v = view();
    return Array.from({ length: count }, (_, i) => bytes(v.getUint32(iovs + i * 8, true), v.getUint32(iovs + i * 8 + 4, true)));
  };
  const readAt = (node, iovs, count, from) => {
    let done = 0;
    for (const piece of pieces(iovs, count)) {
      const part = node.data.subarray(Math.min(from + done, node.size), Math.min(from + done + piece.length, node.size));
      piece.set(part);
      done += part.length;
      if (part.length < piece.length) break;
    }
    return done;
  };
  const writeStat = (at, node) => {
    const v = view();
    for (let i = 0; i < 64; i += 8) v.setBigUint64(at + i, 0n, true);
    v.setBigUint64(at, 1n, true);
    v.setBigUint64(at + 8, node.ino ?? 0n, true);
    v.setUint8(at + 16, node.type ?? 2);
    v.setBigUint64(at + 24, 1n, true);
    v.setBigUint64(at + 32, BigInt(node.size ?? 0), true);
  };

  const system = {
    args_sizes_get(count, size) {
      view().setUint32(count, argv.length, true);
      view().setUint32(size, argv.reduce((n, a) => n + a.length, 0), true);
      return 0;
    },
    args_get(list, at) {
      argv.forEach((arg, i) => {
        view().setUint32(list + i * 4, at, true);
        bytes(at, arg.length).set(arg);
        at += arg.length;
      });
      return 0;
    },
    environ_sizes_get(count, size) {
      view().setUint32(count, 0, true);
      view().setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0,
    clock_time_get(id, _precision, at) {
      const ms = id === 0 ? Date.now() : performance.now();
      view().setBigUint64(at, BigInt(Math.round(ms * 1e3)) * 1000n, true);
      return 0;
    },
    random_get(at, length) {
      // Only used for the names of temporary files.
      const to = bytes(at, length);
      for (let i = 0; i < to.length; i++) to[i] = Math.floor(Math.random() * 256);
      return 0;
    },
    proc_exit(code) {
      throw new Exit(code);
    },
    poll_oneoff: () => E.nosys,

    fd_prestat_get(fd, at) {
      if (!open[fd]?.preopened) return E.badf;
      view().setUint32(at, 0, true);
      view().setUint32(at + 4, 1, true);
      return 0;
    },
    fd_prestat_dir_name(fd, at) {
      if (!open[fd]?.preopened) return E.badf;
      bytes(at, 1)[0] = 47;
      return 0;
    },
    fd_fdstat_get(fd, at) {
      const it = open[fd];
      if (!it) return E.badf;
      const v = view();
      v.setBigUint64(at, 0n, true);
      v.setUint8(at, it.node?.type ?? 2);
      v.setBigUint64(at + 8, ALL_RIGHTS, true);
      v.setBigUint64(at + 16, ALL_RIGHTS, true);
      return 0;
    },
    fd_filestat_get(fd, at) {
      if (!open[fd]) return E.badf;
      writeStat(at, open[fd].node ?? {});
      return 0;
    },
    fd_filestat_set_size(fd, size) {
      const node = open[fd]?.node;
      if (node?.type !== FILE) return E.badf;
      const to = Number(size);
      makeRoom(node, to);
      node.data.fill(0, to, node.size);
      node.size = to;
      return 0;
    },
    fd_filestat_set_times: () => 0,
    fd_close(fd) {
      if (!open[fd]) return E.badf;
      open[fd] = undefined;
      return 0;
    },
    fd_read(fd, iovs, count, at) {
      const it = open[fd];
      if (!it) return E.badf;
      if (it.node?.type === DIRECTORY) return E.isdir;
      const done = it.node ? readAt(it.node, iovs, count, it.at) : 0;
      if (it.node) it.at += done;
      view().setUint32(at, done, true);
      return 0;
    },
    fd_pread(fd, iovs, count, from, at) {
      const node = open[fd]?.node;
      if (node?.type !== FILE) return E.badf;
      view().setUint32(at, readAt(node, iovs, count, Number(from)), true);
      return 0;
    },
    fd_write(fd, iovs, count, at) {
      const it = open[fd];
      if (!it) return E.badf;
      let done = 0;
      for (const piece of pieces(iovs, count)) {
        if (it.stream) {
          const said = words.decode(piece);
          log += said;
          onOutput?.(said);
        } else {
          if (it.append) it.at = it.node.size;
          makeRoom(it.node, it.at + piece.length);
          it.node.data.set(piece, it.at);
          it.at += piece.length;
        }
        done += piece.length;
      }
      view().setUint32(at, done, true);
      return 0;
    },
    fd_seek(fd, offset, whence, at) {
      const it = open[fd];
      if (!it) return E.badf;
      if (!it.node) return E.spipe;
      const to = Number(offset) + (whence === 0 ? 0 : whence === 1 ? it.at : it.node.size);
      if (to < 0) return E.inval;
      it.at = to;
      view().setBigUint64(at, BigInt(to), true);
      return 0;
    },
    fd_readdir(fd, at, length, cookie, used) {
      const node = open[fd]?.node;
      if (node?.type !== DIRECTORY) return E.notdir;
      let done = 0;
      const list = [...node.entries];
      for (let i = Number(cookie); i < list.length && done < length; i++) {
        const name = text.encode(list[i][0]);
        const entry = new Uint8Array(24 + name.length);
        const v = new DataView(entry.buffer);
        v.setBigUint64(0, BigInt(i + 1), true);
        v.setBigUint64(8, list[i][1].ino, true);
        v.setUint32(16, name.length, true);
        v.setUint8(20, list[i][1].type);
        entry.set(name, 24);
        const part = entry.subarray(0, length - done);
        bytes(at + done, part.length).set(part);
        done += part.length;
      }
      view().setUint32(used, done, true);
      return 0;
    },

    path_filestat_get(fd, _flags, path, length, at) {
      const node = find(fd, pathAt(path, length));
      if (!node) return E.noent;
      writeStat(at, node);
      return 0;
    },
    path_open(fd, _look, path, length, how, _rights, _inherited, flags, at) {
      const name = pathAt(path, length);
      let node = find(fd, name);
      if (node && how & 1 && how & 4) return E.exist;
      if (node && how & 2 && node.type !== DIRECTORY) return E.notdir;
      if (!node) {
        if (!(how & 1)) return E.noent;
        const place = parentOf(fd, name);
        if (place.parent?.type !== DIRECTORY) return E.noent;
        node = file();
        node.changed = true;
        place.parent.entries.set(place.name, node);
      } else if (how & 8 && node.type === FILE) {
        node.data = new Uint8Array(0);
        node.size = 0;
        node.changed = true;
      }
      let free = open.indexOf(undefined, 3);
      if (free < 0) free = open.length;
      open[free] = { node, at: 0, append: Boolean(flags & 1) };
      view().setUint32(at, free, true);
      return 0;
    },
    path_create_directory(fd, path, length) {
      const { parent, name } = parentOf(fd, pathAt(path, length));
      if (parent?.type !== DIRECTORY) return E.noent;
      if (parent.entries.has(name)) return E.exist;
      parent.entries.set(name, directory());
      return 0;
    },
    path_unlink_file(fd, path, length) {
      const { parent, name } = parentOf(fd, pathAt(path, length));
      const node = parent?.entries?.get(name);
      if (!node) return E.noent;
      if (node.type === DIRECTORY) return E.isdir;
      parent.entries.delete(name);
      return 0;
    },
    path_remove_directory(fd, path, length) {
      const { parent, name } = parentOf(fd, pathAt(path, length));
      const node = parent?.entries?.get(name);
      if (!node) return E.noent;
      if (node.type !== DIRECTORY) return E.notdir;
      if (node.entries.size) return E.notempty;
      parent.entries.delete(name);
      return 0;
    },
    path_rename(fd, path, length, toFd, toPath, toLength) {
      const from = parentOf(fd, pathAt(path, length));
      const to = parentOf(toFd, pathAt(toPath, toLength));
      const node = from.parent?.entries?.get(from.name);
      if (!node || to.parent?.type !== DIRECTORY) return E.noent;
      from.parent.entries.delete(from.name);
      if (node.type === FILE) node.changed = true;
      to.parent.entries.set(to.name, node);
      return 0;
    },
    path_readlink: () => E.inval,
    path_link: () => E.nosys,
    path_symlink: () => E.nosys,
  };

  const offered = {};
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    if (from !== 'wasi_snapshot_preview1') throw new Error(`The compiler asks for ${from}.${name}, which isn't here`);
    offered[name] = system[name] ?? (() => E.nosys);
  }
  const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: offered });
  memory = instance.exports.memory;
  let code = 0;
  try {
    instance.exports._start();
  } catch (problem) {
    if (!(problem instanceof Exit)) throw Object.assign(problem, { log });
    code = problem.code;
  }
  return { code, log, files: changedFiles(root), memory: memory.buffer.byteLength };
}

/** The files of a tar, for the compiler's own headers. */
export function untar(tar) {
  const words = new TextDecoder();
  const field = (at, length) => words.decode(tar.subarray(at, at + length)).split('\0')[0];
  const out = {};
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const size = parseInt(field(at + 124, 12), 8) || 0;
    const before = field(at + 345, 155);
    if (tar[at + 156] === 48 || tar[at + 156] === 0) {
      out[(before ? `${before}/` : '') + field(at, 100)] = tar.subarray(at + 512, at + 512 + size);
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
