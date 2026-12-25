#!/usr/bin/env bash
# Builds clang and lld for the browser, for ARM only.
#
#   ./build.sh native                      the helpers and clang's own headers
#   ./build.sh wasi small|fast|fast-simd|fast-plain
#
# Based on pmnmalo/clang-arm and YoWASP/clang, see NOTICE.
set -euo pipefail
cd "$(dirname "$0")"
HERE=$PWD

LLVM_REPO=https://github.com/YoWASP/llvm-project
LLVM_REF=97196c8eeb1d495fa43bb8af2fb26af5ef5b89fb   # llvmorg-22.1.0 and YoWASP's changes for the web
WASI_SDK=wasi-sdk-29.0-x86_64-linux
WASI_SDK_URL=https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-29/$WASI_SDK.tar.gz
WASI_SDK_SHA256=87d1d1a2879d139cdc624b968efad3d4a97b8078cdff95e63ac88ecafd1a0171
CHIP=thumbv7em-none-eabihf

fetch_llvm() {
  if [ ! -d llvm-src/.git ]; then
    git init -q llvm-src
    git -C llvm-src remote add origin "$LLVM_REPO"
  fi
  git -C llvm-src fetch -q --depth 1 origin "$LLVM_REF"
  git -C llvm-src checkout -q --force --detach FETCH_HEAD
  test "$(git -C llvm-src rev-parse HEAD)" = "$LLVM_REF"
  for p in "$HERE"/patches/*.patch; do git -C llvm-src apply "$p"; done
}

COMMON=(
  -DLLVM_CCACHE_BUILD=ON
  -DLLVM_TARGETS_TO_BUILD=ARM
  -DLLVM_DEFAULT_TARGET_TRIPLE=$CHIP
  -DLLVM_INCLUDE_TESTS=OFF -DLLVM_INCLUDE_EXAMPLES=OFF
  -DLLVM_INCLUDE_BENCHMARKS=OFF -DLLVM_INCLUDE_DOCS=OFF
  -DCLANG_INCLUDE_TESTS=OFF -DCLANG_INCLUDE_DOCS=OFF
  -DCLANG_ENABLE_STATIC_ANALYZER=OFF
)

native() {
  fetch_llvm
  cmake -G Ninja -B native-build -S llvm-src/llvm "${COMMON[@]}" \
    -DCMAKE_BUILD_TYPE=Release -DLLVM_ENABLE_PROJECTS=clang
  cmake --build native-build --target llvm-min-tblgen llvm-tblgen clang-tblgen clang-resource-headers
  rm -rf headers
  mkdir -p headers/usr
  cp -r native-build/lib/clang/*/include headers/usr/include
}

wasi() {
  local version=$1 kind=Release c_flags='' link_flags='' lto=1
  case $version in
    small) kind=MinSizeRel ;;
    fast) link_flags='-Wl,--lto-O3' ;;
    fast-simd) c_flags='-msimd128'; link_flags='-Wl,--lto-O3' ;;
    fast-plain) lto=0 ;;
    *) echo "No such version: $version" >&2; exit 1 ;;
  esac
  if [ $lto = 1 ]; then c_flags="$c_flags -flto"; link_flags="$link_flags -flto"; fi

  fetch_llvm
  if [ ! -d $WASI_SDK ]; then
    curl -fsSL -o $WASI_SDK.tar.gz $WASI_SDK_URL
    echo "$WASI_SDK_SHA256  $WASI_SDK.tar.gz" | sha256sum -c -
    tar xzf $WASI_SDK.tar.gz
    rm $WASI_SDK.tar.gz
  fi
  local sdk=$HERE/$WASI_SDK
  local root="--sysroot $sdk/share/wasi-sysroot"
  c_flags="$root -mcpu=lime1 -mno-extended-const -D_WASI_EMULATED_MMAN $c_flags"
  link_flags="$root -lwasi-emulated-mman -Wl,--max-memory=4294967296 -Wl,-z,stack-size=8388608,--stack-first -Wl,--strip-all $link_flags"
  cat > Toolchain-$version.cmake <<END
set(CMAKE_SYSTEM_NAME WASI)
set(CMAKE_SYSTEM_VERSION 1)
set(CMAKE_SYSTEM_PROCESSOR wasm32)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
set(CMAKE_C_COMPILER $sdk/bin/clang)
set(CMAKE_C_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_CXX_COMPILER $sdk/bin/clang++)
set(CMAKE_CXX_COMPILER_TARGET wasm32-wasip1)
set(CMAKE_LINKER $sdk/bin/wasm-ld)
set(CMAKE_AR $sdk/bin/ar)
set(CMAKE_RANLIB $sdk/bin/ranlib)
set(CMAKE_C_FLAGS "$c_flags")
set(CMAKE_CXX_FLAGS "$c_flags")
set(CMAKE_EXE_LINKER_FLAGS "$link_flags")
END

  # Every LLVM tool except the one program that is clang and lld in one.
  local off=() dir name
  for dir in llvm-src/llvm/tools/*/; do
    name=$(basename "$dir" | tr 'a-z-' 'A-Z_')
    case $name in LLVM_DRIVER | LLVM_SHLIB) ;; *) off+=("-DLLVM_TOOL_${name}_BUILD=OFF") ;; esac
  done

  cmake -G Ninja -B "wasi-build-$version" -S llvm-src/llvm "${COMMON[@]}" "${off[@]}" \
    -DCMAKE_TOOLCHAIN_FILE="$HERE/Toolchain-$version.cmake" \
    -DCMAKE_BUILD_TYPE=$kind \
    -DLLVM_PARALLEL_LINK_JOBS=1 \
    -DLLVM_NATIVE_TOOL_DIR="$HERE/native-build/bin" \
    -DLLVM_ENABLE_ASSERTIONS=OFF -DLLVM_ENABLE_THREADS=OFF -DLLVM_ENABLE_PIC=OFF \
    -DLLVM_BUILD_SHARED_LIBS=OFF -DLLVM_BUILD_STATIC=ON \
    -DLLVM_BUILD_RUNTIME=OFF -DLLVM_INCLUDE_RUNTIMES=OFF \
    -DLLVM_BUILD_TOOLS=OFF -DLLVM_BUILD_UTILS=OFF -DLLVM_INCLUDE_UTILS=OFF \
    -DLLVM_TOOL_LLVM_DRIVER_BUILD=ON -DLLVM_TOOL_LLVM_SHLIB_BUILD=OFF \
    -DLLVM_ENABLE_PROJECTS="clang;lld" \
    -DCLANG_BUILD_TOOLS=OFF -DCLANG_BUILD_EXAMPLES=OFF \
    -DCLANG_TOOL_CLANG_SCAN_DEPS_BUILD=OFF -DCLANG_TOOL_CLANG_INSTALLAPI_BUILD=OFF \
    -DCLANG_LINKS_TO_CREATE=clang -DLLD_BUILD_TOOLS=OFF \
    -DDEFAULT_SYSROOT=/usr/arm-none-eabi -DCLANG_RESOURCE_DIR=/usr
  cmake --build "wasi-build-$version" --target llvm-driver

  mkdir -p "out/$version"
  cp "wasi-build-$version/bin/llvm" "out/$version/llvm.wasm"
  tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=ustar -cf "out/$version/headers.tar" -C headers usr
  ls -l "out/$version"
}

case ${1:-} in
  native) native ;;
  wasi) wasi "${2:?which version? small, fast, fast-simd or fast-plain}" ;;
  *) sed -n '2,8p' "$0"; exit 1 ;;
esac
