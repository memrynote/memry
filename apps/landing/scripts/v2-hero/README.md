# v2 hero

The room behind the home page hero. Blender renders light, not pictures: the colour of every surface,
the sky, the lamp, the glow of the screens, and 48 frames of bare sunlight from 06:30 to 19:30. The
shader in `src/v2/hero/room-scene.ts` mixes them for any hour and puts the app views on the screens.

```bash
scripts/v2-hero/render.sh            # the desk: big screen and iPhone
scripts/v2-hero/render.sh portrait   # the big screen alone, for tablets held upright
scripts/v2-hero/render.sh pocket     # the iPhone alone, for phones
scripts/v2-hero/render.sh look       # one contact sheet, for look-dev
```

Needs Blender 5.3 with a Metal GPU, and `cwebp`. Images go to `public/hero-v2/room/`, scene numbers
to `src/v2/hero/geometry/`.

`*-day.webp` and `*-night.webp` are stills of the finished hero for browsers without WebGL2.
Take them again from the running page after a render that changes the room.
