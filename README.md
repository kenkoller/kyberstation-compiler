# kyberstation-compiler

Clang and lld, built to run inside a web browser, for the ARM chip in a [Proffieboard](https://pod.hubbe.net/).

[KyberStation](https://github.com/kenkoller/KyberStation) is a hobby project for designing lightsaber blades. To get a design onto a saber, ProffieOS has to be compiled with it. The aim here is that the visitor's own browser can do that: nothing to install, no server, and nobody's settings leave their computer.

**Status: an experiment.** Nothing in here has been used on a saber yet.

## What is in it

- `build.sh` builds the compiler from LLVM's source. Everything it fetches is pinned to one exact version.
- `shell/wasi.mjs` runs it, in a browser or in Node, with all files kept in memory.
- `test/` compiles and links a tiny program and checks what comes out.
- `.github/workflows/build.yml` does all of that on GitHub. Each run leaves the finished files as artifacts.

There are four versions, to find out which is best:

| Name | How it is built |
| --- | --- |
| `small` | for size, the way others build it |
| `fast` | for speed |
| `fast-simd` | for speed, with the browser's wide number instructions |
| `fast-plain` | for speed, without optimizing across files |

## Building it yourself

On Linux with CMake, Ninja and ccache:

```bash
./build.sh native
./build.sh wasi fast
node test/test.mjs out/fast
```

The first time takes hours. It needs about 14 GB of disk and 16 GB of memory.

## Thanks

This stands on other people's work:

- [LLVM](https://llvm.org), which is the compiler.
- [YoWASP](https://github.com/YoWASP/clang) by Catherine "whitequark", who made clang build for the web. The recipe and the changed LLVM source are theirs.
- [clang-arm](https://github.com/pmnmalo/clang-arm) by pmnmalo, who made a version for ARM chips. `build.sh` started as a copy of theirs, and the patch is theirs.

## License

Apache License 2.0 with LLVM exceptions, see [LICENSE](LICENSE). Parts of the recipe come from YoWASP under the Apache License 2.0, see [LICENSE-YoWASP.txt](LICENSE-YoWASP.txt). [NOTICE](NOTICE) says what was changed.
