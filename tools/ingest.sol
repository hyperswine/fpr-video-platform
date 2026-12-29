# tools/ingest.sol -- make the sample video and publish it to the local store:
# what an uploader would send (design sections 4.1 and 6), made here with
# ffmpeg from a generated test pattern, so no media file lives in git.
#
#   fpr sol tools/ingest.sol [--root=data] [--id=sample] [--title=TEXT] [--seconds=30] [--keep-work]
#
# It writes, into ROOT/objects (through `vp put`, which checks every name):
#   - three H.264 renditions as CMAF fMP4 with 4 s segments and aligned,
#     closed GOPs (the ladder of section 4.1: 360p, 720p, 1080p);
#   - one AAC-LC audio rendition shared by all three;
#   - an HLS media playlist per rendition and a multivariant playlist, whose
#     URIs are the bare hashes of what they name (relative to /o/);
#   - a faststart MP4 of the middle rendition and a JPEG poster;
# and then the video pointer ROOT/videos/ID.json (section 4.2).
#
# The picture is ffmpeg's testsrc (a moving pattern with a clock) under light
# noise, so each rendition really is near its bit rate: a clean pattern
# compresses to almost nothing and would make every rendition fit any link.
# The sound is a 440 Hz beep once a second.
#
# Needs ffmpeg with libx264 and the aac encoder. Builds build/vp with $FPR
# (default: fpr) when it is not there. Working files go to work/, removed at
# the end unless --keep-work is given.
J = use "std/jsondoc".
L = use "std/list".
S = use "std/string".
O = use "std/option".

usage = "usage: fpr sol tools/ingest.sol [--root=data] [--id=sample] [--title=TEXT] [--seconds=30] [--keep-work]".

# ---- options --------------------------------------------------------------------------

optionIn : List String -> String -> String -> String .
optionIn argv name fallback = case L.find (fn a -> S.startsWith "--{name}=" a) argv of
    O.Some a -> S.dropLeft (String.len name + 3) a
  | O.None -> fallback.

known : String -> Bool .
known a = a == "--keep-work" or L.any (fn k -> S.startsWith "--{k}=" a) ["root", "id", "title", "seconds"].

setting : String -> String -> String .
setting name fallback = case unwrap (Env.get name) of
    EnvText v -> if v == "" then fallback else v
  | EnvMissing -> fallback.

# ---- processes -------------------------------------------------------------------------

# run a command, answer its standard output; fail with its standard error
capture : List String -> String .
capture argv = case unwrap (Proc.runNow (ProcessSpec argv "" [] "" 0)) of
  ProcessResult status out err -> if status == 0 then out else error "{S.join " " argv}: exit {status}\n{err}".

ffmpeg : List String -> String .
ffmpeg rest = capture (L.append ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", "-y"] rest).

present : String -> Bool .
present path = case unwrap (Proc.runNow (ProcessSpec ["test", "-e", path] "" [] "" 0)) of ProcessResult status _ _ -> status == 0.

ensureVp : String -> Unit .
ensureVp fpr = if present "build/vp" then Unit else buildVp fpr.

buildVp : String -> Unit .
buildVp fpr =
  _ = print "building build/vp with {fpr}";
  capture ["mkdir", "-p", "build"] >>  # fpr build does not make the output's directory
  capture [fpr, "build", "src/main.fpr", "-o", "build/vp"] >>
  Unit.

# ---- encoding ---------------------------------------------------------------------------

# (name, width, height, video kbit/s): the ladder of section 4.1
ladder = [("low", 640, 360, 600), ("mid", 1280, 720, 2500), ("high", 1920, 1080, 5000)].

picture : Int -> Int -> Int -> List String .
picture w h seconds = ["-f", "lavfi", "-i", "testsrc=size={w}x{h}:rate=24:duration={seconds}"].

sound : Int -> List String .
sound seconds = ["-f", "lavfi", "-i", "sine=frequency=440:beep_factor=4:sample_rate=48000:duration={seconds}"].

# H.264 High, a keyframe every 96 frames (4 s at 24 fps) and nowhere else, so
# every rendition's segments start at the same instants.
#
# One thread per encoder. With a VBV cap, x264's rate control gives different
# bytes from run to run when an encoder uses several threads. The same
# pattern should make the same objects: the store is append-only, so a second
# ingest would otherwise add a second copy of every segment. encodeVideo puts
# every encoder in one ffmpeg command, which runs them side by side.
h264 : Int -> List String .
h264 kbps = ["-vf", "noise=alls=8:allf=t,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast",
  "-threads", "1",
  "-profile:v", "high", "-b:v", "{kbps}k", "-maxrate", "{kbps * 11 / 10}k", "-bufsize", "{kbps * 2}k",
  "-g", "96", "-keyint_min", "96", "-sc_threshold", "0"].

aacArgs = ["-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"].

hls : String -> List String .
hls dir = ["-f", "hls", "-hls_time", "4", "-hls_playlist_type", "vod", "-hls_segment_type", "fmp4",
  "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename", "{dir}/seg%03d.m4s", "{dir}/index.m3u8"].

rungName : (String, Int, Int, Int) -> String .
rungName r = case r of (name, _, _, _) -> name.

announce : (String, Int, Int, Int) -> Unit .
announce r = case r of (name, w, h, kbps) -> print "encoding {name}: {w}x{h} at {kbps} kbit/s".

rungPicture : Int -> (String, Int, Int, Int) -> List String .
rungPicture seconds r = case r of (_, w, h, _) -> picture w h seconds.

# the output for the rung that is input i
rungOutput : String -> Int -> (String, Int, Int, Int) -> List String .
rungOutput work i r = case r of (name, _, _, kbps) ->
  L.concat [["-map", "{i}:v"], h264 kbps, ["-an"], hls "{work}/{name}"].

# Every video file in one ffmpeg command: each rung, then the progressive MP4.
# The inputs are one picture per rung, the progressive's picture, then the sound.
encodeVideo : String -> Int -> String .
encodeVideo work seconds =
  n = L.length ladder;
  inputs = L.concat [L.concatMap (fn r -> rungPicture seconds r) ladder, picture 1280 720 seconds, sound seconds];
  rungs = L.concat (L.indexedMap (fn i r -> rungOutput work i r) ladder);
  progressive = L.concat [["-map", "{n}:v", "-map", "{n + 1}:a"], h264 2500, aacArgs,
    ["-movflags", "+faststart", "{work}/progressive.mp4"]];
  ffmpeg (L.concat [inputs, rungs, progressive]).

# ---- playlists ---------------------------------------------------------------------------

# the segment files a media playlist names, with their durations in ms
segmentsOf : String -> List (String, Int) .
segmentsOf text =
  lines = L.filter (fn l -> l != "") (L.map S.trim (S.split "\n" text));
  final = L.fold segmentStep (0, Nil) lines;
  case final of (_, acc) -> acc.

segmentStep : (Int, List (String, Int)) -> String -> (Int, List (String, Int)) .
segmentStep st l = case st of (pending, out) ->
  if S.startsWith "#EXTINF:" l then (durationMs (S.dropLeft 8 l), out)
  else if S.startsWith "#" l then (pending, out)
  else (0, L.append out [(l, pending)]).

# "4.000000," -> 4000, in integers from the decimal text
durationMs : String -> Int .
durationMs t =
  number = case S.split "," t of x :: _ -> x | Nil -> t;
  case S.split "." number of
      [whole, frac] -> wholeNumber whole * 1000 + wholeNumber (S.left 3 (String.cat frac "000"))
    | _ -> wholeNumber number * 1000.

wholeNumber : String -> Int .
wholeNumber t = case S.toInt t of Ok n -> n | Err _ -> error "ingest: not a whole number: {t}".

# the size of each file, from one `wc -c`
sizesOf : List String -> List Int .
sizesOf paths =
  rows = L.filter (fn l -> l != "") (L.map S.trim (S.split "\n" (capture (L.append ["wc", "-c"] paths))));
  L.map (fn p -> sizeIn rows p) paths.

sizeIn : List String -> String -> Int .
sizeIn rows p = case L.find (fn r -> S.endsWith " {p}" r) rows of
    O.Some r -> wholeNumber (case S.split " " r of x :: _ -> x | Nil -> "")
  | O.None -> error "ingest: wc gave no size for {p}".

# (peak, average) bit/s over a rendition's segments
rates : String -> String -> (Int, Int) .
rates dir text =
  segs = segmentsOf text;
  sizes = sizesOf (L.map (fn s -> case s of (name, _) -> "{dir}/{name}") segs);
  pairs = L.zip sizes (L.map (fn s -> case s of (_, ms) -> ms) segs);
  peak = L.fold (fn m p -> case p of (bytes, ms) -> if ms > 0 and bytes * 8000 / ms > m then bytes * 8000 / ms else m) 0 pairs;
  bits = L.fold (fn t p -> case p of (bytes, _) -> t + bytes * 8) 0 pairs;
  ms = L.fold (fn t p -> case p of (_, d) -> t + d) 0 pairs;
  (peak, if ms > 0 then bits * 1000 / ms else 0).

# ---- the store ------------------------------------------------------------------------------

# store files with `vp put`: (hash, path) for each
putAll : String -> List String -> List (String, String) .
putAll root paths = L.filterMap hashLine (S.split "\n" (capture (L.append ["build/vp", "put", "--root={root}"] paths))).

hashLine : String -> O.Option (String, String) .
hashLine l = case S.indexOf "  " l of
    O.Some i -> O.Some (S.left i l, S.dropLeft (i + 2) l)
  | O.None -> O.None.

hashOf : List (String, String) -> String -> String .
hashOf hashes path = case L.find (fn hp -> case hp of (_, p) -> p == path) hashes of
    O.Some (h, _) -> h
  | O.None -> error "ingest: {path} was not stored".

# a media playlist with its init segment and segments named by their hashes
rewrite : String -> List (String, String) -> String -> String .
rewrite dir hashes text = S.join "\n" (L.map (fn l -> rewriteLine dir hashes l) (S.split "\n" text)).

rewriteLine : String -> List (String, String) -> String -> String .
rewriteLine dir hashes l =
  if S.startsWith "#EXT-X-MAP:URI=\"" l then "#EXT-X-MAP:URI=\"{hashOf hashes "{dir}/init.mp4"}\""
  else if l == "" or S.startsWith "#" l then l
  else hashOf hashes "{dir}/{l}".

# the files of one rendition directory: its init segment, then its segments
filesOf : String -> List String .
filesOf dir = "{dir}/init.mp4" :: L.map (fn s -> case s of (name, _) -> "{dir}/{name}") (segmentsOf (readNow "{dir}/index.m3u8")).

hashPlaylist : List (String, String) -> String -> String .
hashPlaylist hashes dir =
  _ = writeNow "{dir}/hashed.m3u8" (rewrite dir hashes (readNow "{dir}/index.m3u8"));
  "{dir}/hashed.m3u8".

probeField : J.Json -> String -> String .
probeField doc name = case J.get name doc of
    Ok (J.JStr s) -> s
  | Ok (J.JNum n) -> "{n}"
  | _ -> error "ingest: vp probe gave no {name}".

probeInit : String -> J.Json .
probeInit path = case J.parse (capture ["build/vp", "probe", path]) of
    Ok doc -> doc
  | Err why -> error "ingest: vp probe {path}: {why}".

# one EXT-X-STREAM-INF entry; BANDWIDTH counts the audio the variant plays too
variant : String -> List (String, String) -> String -> (Int, Int) -> String -> String .
variant work lists audioCodecs audio name =
  d = "{work}/{name}";
  doc = probeInit "{d}/init.mp4";
  (peak, average) = rates d (readNow "{d}/index.m3u8");
  (apeak, aaverage) = audio;
  S.join "\n" [
    "#EXT-X-STREAM-INF:BANDWIDTH={peak + apeak},AVERAGE-BANDWIDTH={average + aaverage},RESOLUTION={probeField doc "width"}x{probeField doc "height"},FRAME-RATE=24.000,CODECS=\"{probeField doc "codecs"},{audioCodecs}\",AUDIO=\"aac\"",
    hashOf lists "{d}/hashed.m3u8"].

# ---- the run -------------------------------------------------------------------------------

argv =
  >! args Unit.

>! _ = (case L.find (fn a -> not (known a)) argv of O.Some a -> error "ingest: unknown argument {a}\n{usage}" | O.None -> Unit);
   root = optionIn argv "root" "data";
   id = optionIn argv "id" "sample";
   title = optionIn argv "title" "Test pattern";
   seconds = wholeNumber (optionIn argv "seconds" "30");
   _ = (if seconds < 1 then error "ingest: --seconds must be at least 1" else Unit);
   work = "work";
   _ = ensureVp (setting "FPR" "fpr") >>
       capture ["rm", "-rf", work] >>
       capture (L.append ["mkdir", "-p", "{work}/audio"] (L.map (fn r -> "{work}/{rungName r}") ladder)) >>
       L.map announce ladder >>
       print "encoding the progressive MP4 (720p, faststart)" >>
       encodeVideo work seconds >>
       print "encoding audio (AAC-LC at 128 kbit/s) and the poster" >>
       ffmpeg (L.append (sound seconds) (L.append ["-vn"] (L.append aacArgs (hls "{work}/audio")))) >>
       ffmpeg (L.append (picture 1280 720 1) ["-frames:v", "1", "-q:v", "3", "{work}/poster.jpg"]);
   dirs = L.append (L.map (fn r -> "{work}/{rungName r}") ladder) ["{work}/audio"];
   media = L.append (L.concatMap filesOf dirs) ["{work}/progressive.mp4", "{work}/poster.jpg"];
   _ = print "storing {L.length media} media objects";
   hashes = putAll root media;
   lists = putAll root (L.map (fn d -> hashPlaylist hashes d) dirs);
   audioCodecs = probeField (probeInit "{work}/audio/init.mp4") "codecs";
   audio = rates "{work}/audio" (readNow "{work}/audio/index.m3u8");
   master = S.join "\n" (L.append [
     "#EXTM3U",
     "#EXT-X-VERSION:7",
     "#EXT-X-INDEPENDENT-SEGMENTS",
     "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"aac\",NAME=\"Beeps\",LANGUAGE=\"en\",DEFAULT=YES,AUTOSELECT=YES,CHANNELS=\"2\",URI=\"{hashOf lists "{work}/audio/hashed.m3u8"}\""]
     (L.append (L.map (fn r -> variant work lists audioCodecs audio (rungName r)) ladder) [""]));
   _ = writeNow "{work}/master.m3u8" master;
   manifest = hashOf (putAll root ["{work}/master.m3u8"]) "{work}/master.m3u8";
   pointer = J.JObj [
     ("format", J.JNum 1), ("id", J.JStr id), ("title", J.JStr title), ("uploader", J.JStr "fpr-video-platform"),
     ("duration_ms", J.JNum (seconds * 1000)), ("state", J.JStr "ready"),
     ("manifest", J.JStr manifest), ("progressive", J.JStr (hashOf hashes "{work}/progressive.mp4")),
     ("poster", J.JStr (hashOf hashes "{work}/poster.jpg"))];
   _ = capture ["mkdir", "-p", "{root}/videos"] >>
       writeNow "{root}/videos/{id}.json" (String.cat (J.pretty pointer) "\n");
   _ = (if L.member "--keep-work" argv then "" else capture ["rm", "-rf", work]);
   print "published {id}: manifest {manifest}\n  pointer: {root}/videos/{id}.json\n  serve it: build/vp serve --root={root}, then open http://127.0.0.1:8080/watch/{id}".
