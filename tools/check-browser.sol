# tools/check-browser.sol -- playback in a real browser, against the design's
# timing contract (section 7.3), then accounts and uploads. It builds
# build/vp, serves the store on a free port, runs tests/browser/playback.cjs
# against it and stops the server; then it makes a scratch root with one
# account (`vp user add`) and a 4 s clip (ffmpeg's testsrc), serves that with
# a 1 MB upload cap and a brake of 3, and runs tests/browser/upload.cjs.
#
#   fpr sol tools/check-browser.sol [--root=data] [--video=sample] [--runs=3]
#
# Needs ffmpeg and ffprobe on PATH for the upload check, the video ingested first (fpr sol tools/ingest.sol), Node with
# Playwright on NODE_PATH, and a Chromium that plays H.264 and AAC:
# Playwright's own, or the one CHROME_BIN names. Builds with $FPR (default:
# fpr; FPR_HOME as the environment has it). The exit status is the check's: 0 when every budget it checks is met.
L = use "std/list".
S = use "std/string".
O = use "std/option".

usage = "usage: fpr sol tools/check-browser.sol [--root=data] [--video=sample] [--runs=3]".

optionIn : List String -> String -> String -> String .
optionIn argv name fallback = case L.find (fn a -> S.startsWith "--{name}=" a) argv of
    O.Some a -> S.dropLeft (strlen name + 3) a
  | O.None -> fallback.

known : String -> Bool .
known a = L.any (fn k -> S.startsWith "--{k}=" a) ["root", "video", "runs"].

setting : String -> String -> String .
setting name fallback = case unwrap (Env.get name) of
    EnvText v -> if v == "" then fallback else v
  | EnvMissing -> fallback.

# run a command, answer its standard output; fail with its standard error
capture : List String -> String .
capture argv = case unwrap (Proc.runNow (ProcessSpec argv "" [] "" 0)) of
  ProcessResult status out err -> if status == 0 then out else error "{S.join " " argv}: exit {status}\n{err}".

present : String -> Bool .
present path = case unwrap (Proc.runNow (ProcessSpec ["test", "-e", path] "" [] "" 0)) of ProcessResult status _ _ -> status == 0.

# Node must load Playwright before anything is started for it
needPlaywright : Unit -> Unit .
needPlaywright u = case Proc.runNow (ProcessSpec ["node", "-e", "require('playwright')"] "" [] "" 0) of
    Err why -> error "check-browser: cannot run node: {why}"
  | Ok (ProcessResult status _ err) ->
      if status == 0 then Unit
      else error "check-browser: Node cannot load Playwright; set NODE_PATH to a node_modules that has it (README, \"The browser check\")\n{err}".

# "vp: serving ROOT at http://HOST:PORT/" -> "http://HOST:PORT"
baseIn : String -> String .
baseIn line = case L.reverse (S.split "http://" (S.trim line)) of
    hostPort :: _ -> "http://{S.left (strlen hostPort - 1) hostPort}"
  | Nil -> "".

# the check, against an origin that has said where it listens
browse : String -> String -> String -> Result Int String .
browse base video runs = Proc.inheritNow (ProcessSpec
  ["node", "tests/browser/playback.cjs", base, "build/browser-check.json"]
  "" [("VIDEO", video), ("RUNS", runs)] "" 0).

# the upload check's account
checkUser = "checker".
checkPassword = "a password for the browser check".
checkName = "Check Person".

uploadCheck : String -> String -> Result Int String .
uploadCheck base clip = Proc.inheritNow (ProcessSpec
  ["node", "tests/browser/upload.cjs", base, "build/upload-check.json"]
  "" [("VP_USER", checkUser), ("VP_PASSWORD", checkPassword), ("VP_VIDEO_FILE", clip), ("VP_NAME", checkName),
      ("VP_MAX_MB", "1"), ("VP_LOCKOUT", "3")] "" 0).

# start `vp serve` with these arguments, run `check` against it, stop it
served : List String -> (String -> Result Int String) -> Result Int String .
served serveArgs check =
  server = unwrap (Child.open (L.append ["build/vp", "serve"] serveArgs));
  (said, server2) = Child.expect "/\n" 10000 server;
  outcome = (case said of
      Err why -> Err "the origin did not start: {why}"
    | Ok bytes -> (case baseIn (Utf8.decodeReplace bytes) of
          "" -> Err "the origin said something else: {Utf8.decodeReplace bytes}"
        | base -> (_ = print "origin at {base}"; check base)));
  _ = Child.kill server2;
  outcome.

argv =
  >! args Unit.

>! _ = (case L.find (fn a -> not (known a)) argv of O.Some a -> error "check-browser: unknown argument {a}\n{usage}" | O.None -> Unit);
   root = optionIn argv "root" "data";
   video = optionIn argv "video" "sample";
   runs = optionIn argv "runs" "3";
   _ = (case S.toInt runs of Ok n -> (if n < 1 then error "check-browser: --runs must be at least 1" else Unit) | Err _ -> error "check-browser: --runs must be a whole number");
   _ = (if present "{root}/videos/{video}.json" then Unit
        else error "check-browser: {root}/videos/{video}.json is missing; ingest first: fpr sol tools/ingest.sol --root={root} --id={video}");
   _ = needPlaywright Unit;
   fpr = setting "FPR" "fpr";
   _ = print "building build/vp with {fpr}";
   _ = capture ["mkdir", "-p", "build"];  # fpr build does not make the output's directory
   _ = capture [fpr, "build", "src/main.fpr", "-o", "build/vp"];
   playback = served ["--root={root}", "--port=0", "--quiet"] (fn base -> browse base video runs);
   scratch = "build/browser-upload";
   _ = capture ["rm", "-rf", scratch];
   _ = capture ["mkdir", "-p", scratch];
   _ = (case unwrap (Proc.runNow (ProcessSpec ["build/vp", "user", "add", "--root={scratch}", "--iterations=20000", "--name={checkName}", checkUser] "" [] "{checkPassword}\n" 0)) of
       ProcessResult status _ err -> if status == 0 then Unit else error "check-browser: vp user add: {err}");
   clip = "{scratch}/clip.mp4";
   _ = capture ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=4",
     "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clip];
   uploads = served ["--root={scratch}", "--port=0", "--quiet", "--max-upload-mb=1", "--lockout-after=3"] (fn base -> uploadCheck base clip);
   (case (playback, uploads) of
       (Ok 0, Ok 0) -> print "browser check passed; results in build/browser-check.json and build/upload-check.json"
     | (Err why, _) -> error "check-browser: {why}"
     | (_, Err why) -> error "check-browser: {why}"
     | (a, b) -> (_ = print "browser check failed (playback {a}, uploads {b}); results in build/browser-check.json and build/upload-check.json"; Script.exit 1)).
