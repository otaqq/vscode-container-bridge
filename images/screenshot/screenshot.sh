#!/bin/sh
# Takes images/screenshot.png: VS Code with the demo's results (Hyprland, grim). Run from the repository root.
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
SHOT_READY=$dir/ready SHOT_DONE=$dir/done node images/screenshot/run.mjs &
node=$!
while [ ! -e "$dir/ready" ]; do sleep 0.5; kill -0 $node 2>/dev/null || exit 1; done
addr=$(hyprctl clients -j | node -e 'const c=JSON.parse(require("fs").readFileSync(0,"utf8")).filter(w=>/demo/.test(w.title)); console.log(c.at(-1).address)')
sleep 1.5
geo=$(hyprctl clients -j | node -e 'const w=JSON.parse(require("fs").readFileSync(0,"utf8")).find(w=>w.address===process.argv[1]); console.log(`${w.at[0]},${w.at[1]} ${w.size[0]}x${w.size[1]}`)' "$addr")
grim -g "$geo" "$dir/shot.png"
# Without the title bar, which says "Extension Development Host"
magick "$dir/shot.png" -gravity north -chop 0x30 images/screenshot.png
touch "$dir/done"
wait $node || true
echo "images/screenshot.png ($geo)"
