// Build the speech server and fetch its model for the installer. Everything is
// pinned: Git verifies the source commit and the model must match its SHA-256.
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { files, model } = require("../app/whisper");

const source = {
  url: "https://github.com/ggml-org/whisper.cpp",
  // v1.9.6
  commit: "96ec4d9823e9d0211944172da35f9f29134af990",
};
const weights = {
  url:
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/" +
    model,
  sha256: "422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898",
};
const project = join(__dirname, "..");
const recipe = join(project, "packaging", "whisper");
const { platform, arch } = process;
// These match electron-builder's ${os} and ${arch}.
const os = { darwin: "mac", win32: "win" }[platform];
const output = join(project, "vendor", "whisper", os + "-" + arch);

function run(program, args, cwd) {
  const { status, error } = spawnSync(program, args, {
    cwd,
    stdio: "inherit",
  });
  if (error?.code === "ENOENT")
    throw Error(
      `${program} is required to build speech recognition. Install Git, CMake and a C++ toolchain (Xcode Command Line Tools or Visual Studio Build Tools).`,
    );
  if (error) throw error;
  if (status) throw Error(`${program} exited with ${status}.`);
}
const digest = (data) => createHash("sha256").update(data).digest("hex");

const common = [
  "-DCMAKE_BUILD_TYPE=Release",
  "-DCMAKE_PROJECT_INCLUDE=" + join(recipe, "parent.cmake"),
  "-DBUILD_SHARED_LIBS=OFF",
  "-DWHISPER_BUILD_IS_DEV=OFF",
  "-DWHISPER_BUILD_TESTS=OFF",
  // Never tune for the build machine. The app runs on other people's.
  "-DGGML_NATIVE=OFF",
  "-DGGML_OPENMP=OFF",
  "-DGGML_CCACHE=OFF",
];
const builds =
  platform === "win32"
    ? {
        // A clean Windows install has no Visual C++ runtime, so link it in.
        "whisper-server.exe": ["-DGGML_AVX2=ON"],
        // Some Celeron and Pentium PCs have no AVX. Opensky switches to this
        // copy if the first one stops on an unsupported instruction.
        "whisper-server-compat.exe": [
          "-DGGML_AVX=OFF",
          "-DGGML_AVX2=OFF",
          "-DGGML_BMI2=OFF",
          "-DGGML_FMA=OFF",
          "-DGGML_F16C=OFF",
        ],
      }
    : {
        "whisper-server": [
          "-DCMAKE_OSX_ARCHITECTURES=" + (arch === "x64" ? "x86_64" : arch),
          "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0",
          "-DGGML_METAL=ON",
          "-DGGML_METAL_EMBED_LIBRARY=ON",
        ],
      };
const windows = [
  "-A",
  arch === "arm64" ? "ARM64" : "x64",
  "-DCMAKE_POLICY_DEFAULT_CMP0091=NEW",
  "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded",
];

function build(work) {
  const checkout = join(work, "source");
  fs.mkdirSync(checkout);
  run("git", ["init", "-q"], checkout);
  run(
    "git",
    ["fetch", "-q", "--depth", "1", source.url, source.commit],
    checkout,
  );
  run("git", ["checkout", "-q", "FETCH_HEAD"], checkout);
  for (const [name, flags] of Object.entries(builds)) {
    const dir = join(work, name);
    run("cmake", [
      "-S",
      checkout,
      "-B",
      dir,
      ...common,
      ...(platform === "win32" ? windows : []),
      ...flags,
    ]);
    run("cmake", [
      "--build",
      dir,
      "--config",
      "Release",
      "--target",
      "whisper-server",
      "--parallel",
    ]);
    const exe = platform === "win32" ? "whisper-server.exe" : "whisper-server";
    const built = [
      join(dir, "bin", "Release", exe),
      join(dir, "bin", exe),
    ].find(fs.existsSync);
    if (!built) throw Error("CMake did not produce " + exe + ".");
    if (platform === "win32") {
      const runtime = fs
        .readFileSync(built)
        .toString("latin1")
        .match(/\b(?:msvcp|vcruntime|vcomp|libomp)\d+[\w.]*\.dll/i);
      if (runtime)
        throw Error(name + " needs " + runtime[0] + ", missing on clean PCs.");
    } else run("strip", ["-x", built]);
    fs.copyFileSync(built, join(output, name));
  }
  fs.copyFileSync(join(checkout, "LICENSE"), join(output, "LICENSE"));
}

async function download() {
  const file = join(output, model);
  if (fs.existsSync(file) && digest(fs.readFileSync(file)) === weights.sha256)
    return;
  console.log("Downloading " + model);
  const res = await fetch(weights.url);
  if (!res.ok) throw Error("Model download returned " + res.status + ".");
  const data = Buffer.from(await res.arrayBuffer());
  if (digest(data) !== weights.sha256)
    throw Error("The downloaded model does not match its checksum.");
  fs.writeFileSync(file, data);
}

async function main() {
  if (!os) {
    console.log("Speech recognition is packaged on macOS and Windows only.");
    return;
  }
  fs.mkdirSync(output, { recursive: true });
  await download();
  const stamp = join(output, ".build");
  const id = digest(
    JSON.stringify([source, common, builds, platform === "win32" && windows]) +
      fs.readFileSync(join(recipe, "parent.cpp")) +
      fs.readFileSync(join(recipe, "parent.cmake")),
  );
  const complete = files(platform).every((f) => fs.existsSync(join(output, f)));
  if (
    complete &&
    fs.existsSync(stamp) &&
    fs.readFileSync(stamp, "utf8") === id
  ) {
    console.log("Speech recognition is up to date in " + output);
    return;
  }
  const work = fs.mkdtempSync(join(tmpdir(), "opensky-whisper-"));
  try {
    build(work);
    fs.writeFileSync(stamp, id);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log("Speech recognition built in " + output);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
