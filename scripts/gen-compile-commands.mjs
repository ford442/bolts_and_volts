// Writes compile_commands.json (git-ignored: it holds this machine's paths) so clangd can resolve the C++ sources, the
// emscripten headers (<emscripten/val.h>, <emscripten/bind.h>) included. `npm run gen:compile-commands`.
//
// Two groups of entries: the WASM build (cpp/emscripten-common.response; its flags, plus the emsdk include folders),
// and the native tests (tests/native + the sim sources, the flags of scripts/test-sim.sh; no emscripten).
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

const root = process.cwd();
const lines = (file) => readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const path = `${dir}/${entry.name}`;
  return entry.isDirectory() ? walk(path) : [path];
});

// Where emsdk is, in the order scripts/with-emsdk.sh looks.
const emsdk = [process.env.EMSDK, process.env.EMSDK_PATH, `${homedir()}/emsdk`, '/root/emsdk']
  .find((dir) => dir && existsSync(`${dir}/upstream/emscripten/system/include`));
// emscripten's own libc++ and libc (the sysroot the first build populates), not the host's: mixing them breaks clang.
const sysroot = [process.env.EM_CACHE && `${process.env.EM_CACHE}/sysroot`, `${root}/.emscripten_cache/sysroot`, emsdk && `${emsdk}/upstream/emscripten/cache/sysroot`]
  .find((dir) => dir && existsSync(`${dir}/include/c++/v1`));
const emsdkIncludes = emsdk
  ? [
      sysroot && `${sysroot}/include/c++/v1`,
      sysroot && `${sysroot}/include/compat`,
      sysroot && `${sysroot}/include`,
      `${emsdk}/upstream/emscripten/system/include`,
    ].filter((dir) => dir && existsSync(dir))
  : [];
if (emsdk && !sysroot) console.warn('No emscripten sysroot yet: run `npm run build:wasm` once so libc++ headers exist, then regenerate.');
if (!emsdk) console.warn('emsdk not found ($EMSDK, $EMSDK_PATH, ~/emsdk, /root/emsdk): <emscripten/...> headers will not resolve.');

const wasmFlags = lines('cpp/emscripten-common.response').filter((line) => line.startsWith('-std') || line.startsWith('-W'));
const wasmSources = lines('cpp/emscripten-common.response').filter((line) => line.endsWith('.cpp'));
const simSources = lines('cpp/sim-sources.txt');
const testSources = walk('tests/native').filter((path) => path.endsWith('.cpp') && !path.includes('third_party'));

// emscripten's libc++ needs the clang it ships with (a distro clang is often too old for it); the native tests use the host's.
const wasmClang = emsdk && existsSync(`${emsdk}/upstream/bin/clang++`) ? `${emsdk}/upstream/bin/clang++` : 'clang++';
const entry = (file, flags, compiler = 'clang++') => ({ directory: root, file, arguments: [compiler, ...flags, '-c', file] });
const wasmArgs = [...wasmFlags, '--target=wasm32-unknown-emscripten', '-nostdinc++', '-Icpp/src', ...emsdkIncludes.map((dir) => `-isystem${dir}`), '-D__EMSCRIPTEN__'];
const nativeArgs = ['-std=c++17', '-Wall', '-Wextra', '-ffp-contract=off', '-Icpp/src', '-Itests/native', '-Itests/native/third_party'];

const database = [
  ...wasmSources.map((file) => entry(file, wasmArgs, wasmClang)),
  ...[...simSources, ...testSources].map((file) => entry(file, nativeArgs)),
];
writeFileSync('compile_commands.json', `${JSON.stringify(database, null, 2)}\n`);
console.log(`compile_commands.json: ${database.length} entries${emsdk ? `, emscripten headers from ${emsdk}` : ''}.`);
