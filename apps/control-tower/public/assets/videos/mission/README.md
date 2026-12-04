# Hero mission video

The Control Tower landing hero plays a full-bleed background video from this
folder. The default reusability clip **is committed** so the demo ships
working out of the box:

    apps/control-tower/public/assets/videos/mission/mission_reusability.mp4

To use your own footage, replace that file in place (same name). Any *other*
media dropped in this folder stays git-ignored — only the two theme videos
(`mission_reusability.mp4`, `mission_control.mp4`) and their posters are
tracked. Use footage you have the rights to redistribute.

Each video has a committed poster, shown before the video decodes. Each is the
video's own first frame at 1280px, so it always matches the clip:

    apps/control-tower/public/assets/videos/mission/mission_reusability_poster.jpg
    apps/control-tower/public/assets/videos/mission/mission_control_poster.jpg

If you replace a video, regenerate its poster from the new clip's first frame.

The server streams these with HTTP range support at
`/assets/videos/mission/…`. With no file present the hero degrades gracefully
to a cinematic gradient — the page never breaks.

Guidance: use footage you have the rights to. An H.264 .mp4, 1080p, muted,
a few seconds looping, keeps the page light.
