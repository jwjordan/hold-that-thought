# Hold That Thought: the bar app

This folder is the BUSY Bar app, `app.jwjordan.hold_that_thought`, and the folder the BUSY Bar Apps Catalog builds. What the app does, how to use it with the Chrome companion and how the two exchange files are in the [root README](../README.md).

## Build and install

Use Node 24. With the bar connected over USB:

```sh
npm ci
npm test              # unit tests on Node
npm run typecheck     # tsc twice: the app (tsconfig.json), then the tests (tsconfig.test.json)
npm run build         # busy-cli build: writes dist/app.jwjordan.hold_that_thought.tgz
npm run app:install   # install the build on the bar
npm run app:run       # start it
```

## Layout

```
src/
  main.ts            entry point: connects the runtime to the device and calls main()
  core/              the state machine (machine.ts), saved state (persist.ts), view model (view.ts), types
  ui/                the words on the rear (copy.ts), both displays as elements (screens.ts),
                     text wrapping and paging (text.ts), sizes, fonts, colors and element ids (theme.ts)
  io/                runtime and input (runtime.ts), inbox polling and outbox writing (mailbox.ts),
                     the draw queue (draw.ts), settings (settings.ts)
  appmeta/           manifest.json, settings.json, icon_front_8x8.png, icon_back_11x11.png
shared/
  protocol.ts        the inbox and outbox formats, also imported by the Chrome companion
  fold.ts            folds text to printable ASCII for the bar's fonts
  datetime.ts        the local date
  device.ts          the device calls: drawing, settings, file read and write
test/                unit tests, run with node --test
types/               type declarations for the device runtime
CATALOG.md           the description shown on the catalog page
```

The icons are drawn by `tools/bar-icons.ts` at the repository root (`node tools/bar-icons.ts`).

## Contributing

The rules for changing this app, including the device's lifecycle and resource limits, are in [AGENTS.md](AGENTS.md).
