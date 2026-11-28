# makefun-png-squeeze

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/anthony11122/makefun-png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/anthony11122/makefun-png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG squeezer: for every screenshot it picks the smallest colour form (palette, grey, grey+alpha, transparent-key or full RGB/RGBA), screens filter variants by real deflate size, and writes back exactly the same pixels. Local score on the practice set: 699,897 vs the house baseline's 420,399 (+66%), all 8 images pixel-exact.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<dir holding the input instances> MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/image.png` and writes the squeezed PNG to `<output>/<id>/image.png`. Node 22, built-ins only.

---

<sub>Entered on [make.fun](https://make.fun/?ref=pgqm2t6a&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
