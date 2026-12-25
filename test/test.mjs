// Compiles and links a tiny program with a finished compiler, twice, and
// checks what comes out.  node test/test.mjs out/fast
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { run, untar } from '../shell/wasi.mjs';

const where = process.argv[2];
if (!where) throw new Error('Which compiler? node test/test.mjs out/fast');
const here = (name) => new Uint8Array(readFileSync(new URL(name, import.meta.url)));
const check = (ok, what) => {
  if (!ok) throw new Error(what);
};

// What the program must be, whichever compiler of this LLVM version made it.
// It was first made with @silinx/clang-arm 22.1.0-6.
const EXPECTED = '54e6fcf657e6065b';

const wasm = readFileSync(join(where, 'llvm.wasm'));
const headers = untar(new Uint8Array(readFileSync(join(where, 'headers.tar'))));
const started = performance.now();
const module = await WebAssembly.compile(wasm);
const seconds = () => ((performance.now() - started) / 1000).toFixed(1);

const CHIP = ['--target=thumbv7em-none-eabihf', '-mcpu=cortex-m4', '-mthumb', '-mfloat-abi=hard', '-mfpu=fpv4-sp-d16'];
function build() {
  const made = run(
    module,
    ['clang', ...CHIP, '-c', '-Oz', '-std=gnu++11', '-Wall', '-Werror', '-fno-rtti', '-fno-exceptions',
      '-fno-threadsafe-statics', '-ffunction-sections', '-fdata-sections', '-ffast-math', 'small.cpp', '-o', 'small.o'],
    { ...headers, 'small.cpp': here('small.cpp') },
  );
  check(made.code === 0, `clang stopped:\n${made.log}`);
  const joined = run(module, ['ld.lld', '-T', 'small.ld', '--gc-sections', '--icf=safe', 'small.o', '-o', 'small.elf'], {
    'small.o': made.files['small.o'],
    'small.ld': here('small.ld'),
  });
  check(joined.code === 0, `lld stopped:\n${joined.log}`);
  return joined.files['small.elf'];
}

/** What would go into the chip: every part of the file that is loaded. */
function image(elf) {
  const v = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  check(v.getUint32(0) === 0x7f454c46 && v.getUint16(18, true) === 40, 'This is not a program for ARM');
  const parts = [];
  for (let i = 0; i < v.getUint16(44, true); i++) {
    const at = v.getUint32(28, true) + i * v.getUint16(42, true);
    const size = v.getUint32(at + 16, true);
    if (v.getUint32(at, true) === 1 && size) {
      parts.push({ to: v.getUint32(at + 12, true) - 0x08000000, bytes: elf.subarray(v.getUint32(at + 4, true)).subarray(0, size) });
    }
  }
  const out = new Uint8Array(Math.max(...parts.map((p) => p.to + p.bytes.length)));
  for (const { to, bytes } of parts) out.set(bytes, to);
  return out;
}

const first = image(build());
const again = image(build());
const print = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
check(print(first) === print(again), 'Two builds of the same program differ');
const table = new DataView(first.buffer);
check(table.getUint32(0, true) === 0x20004000, 'The stack is in the wrong place');
for (const slot of [1, 15]) check(table.getUint32(slot * 4, true) & 1, `Routine ${slot} is missing from the table`);

const broken = run(module, ['clang', ...CHIP, '-c', 'broken.cpp', '-o', 'broken.o'], {
  'broken.cpp': new TextEncoder().encode('int main() { return missing; }\n'),
});
check(broken.code !== 0 && broken.log.includes("undeclared identifier 'missing'"), 'A mistake is not reported');

const megabytes = (n) => `${(n / 1e6).toFixed(1)} MB`;
const row = `| ${where} | ${megabytes(wasm.length)} | ${megabytes(gzipSync(wasm).length)} | ${first.length} bytes, ${print(first)} | ${seconds()} s |`;
console.log(row);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| Compiler | Size | Compressed | Test program | Test took |\n| --- | --- | --- | --- | --- |\n${row}\n`);
}
check(print(first) === EXPECTED, `The test program came out as ${print(first)}, it should be ${EXPECTED}`);
