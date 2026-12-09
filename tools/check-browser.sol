# tools/check-browser.sol -- playback in a real browser, against the design's
# timing contract (section 7.3). It builds build/vp and the ABR cases
# (tools/abr-vectors.fpr), serves the store on a free port, runs
# tests/browser/playback.cjs against it and stops the server.
#
#   fpr sol tools/check-browser.sol [--root=data] [--video=sample] [--runs=3]
#
# Needs the video ingested first (fpr sol tools/ingest.sol), Node with
# Playwright on NODE_PATH, and a Chromium that plays H.264 and AAC:
# Playwright's own, or the one CHROME_BIN names. Builds with $FPR (default:
# fpr). The exit status is the check's: 0 when every budget it checks is met.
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
  ["node", "tests/browser/playback.cjs", base, "build/abr-vectors.json", "build/browser-check.json"]
  "" [("VIDEO", video), ("RUNS", runs)] "" 0).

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
   _ = print "building build/vp and build/abr-vectors with {fpr}";
   _ = capture ["mkdir", "-p", "build"];  # fpr build does not make the output's directory
   _ = capture [fpr, "build", "src/main.fpr", "-o", "build/vp"];
   _ = capture [fpr, "build", "tools/abr-vectors.fpr", "-o", "build/abr-vectors"];
   _ = writeNow "build/abr-vectors.json" (capture ["build/abr-vectors"]);
   server = unwrap (Child.open ["build/vp", "serve", "--root={root}", "--port=0", "--quiet"]);
   (said, server2) = Child.expect "/\n" 10000 server;
   outcome = (case said of
       Err why -> Err "the origin did not start: {why}"
     | Ok bytes -> (case baseIn (Utf8.decodeReplace bytes) of
           "" -> Err "the origin said something else: {Utf8.decodeReplace bytes}"
         | base -> (_ = print "origin at {base}"; browse base video runs)));
   _ = Child.kill server2;
   (case outcome of
       Ok 0 -> print "browser check passed; results in build/browser-check.json"
     | Ok status -> (_ = print "browser check failed (exit {status}); results in build/browser-check.json"; Script.exit 1)
     | Err why -> error "check-browser: {why}").
