<p align="center">
  <img alt="Xi" src="assets/xi.svg" width="128">
</p>

<h3 align="center">Installer for IW4x</h3>

<p align="center">
  <img alt="Platforms" src="https://img.shields.io/badge/platform-Windows%20%7C%20Linux-89BD24">
  <img alt="License" src="https://img.shields.io/badge/license-GPL--3.0%2B-89BD24">
  <a href="https://www.electronjs.org"><img alt="Built with Electron" src="https://img.shields.io/badge/built%20with-Electron-89BD24"></a>
</p>

![Xi's welcome page](.github/screenshot.png)

## Development

Xi is an Electron application written in TypeScript, with React for its
pages. Node runs in a container, built from the `Containerfile` with
Podman:

```
git clone https://github.com/iw4x/xi.git
cd xi

podman build -t localhost/xi-review .
podman run --rm --userns=keep-id:uid=1000,gid=1000 \
  -v "$PWD:/project:Z" localhost/xi-review npm ci
```

Then run the scripts in the same way, for example:

```
podman run --rm --userns=keep-id:uid=1000,gid=1000 \
  -v "$PWD:/project:Z" localhost/xi-review npm run check
```

The scripts:

* `npm run check`: type checking and linting, then the unit tests.
* `npm run e2e`: package a test build and run the end-to-end tests against
  it, with a fake Steam and a local CDN.
* `npm run package`: build Xi into `out/`.
* `npm run release`: make the current platform's Velopack release in
  `out/releases/`.

## License

Xi is licensed under the GNU General Public License, version 3, with the
option of any later version.
