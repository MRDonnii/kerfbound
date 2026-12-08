# Kerfbound

Kerfbound is a browser-based workshop controller for a USB vinyl plotter and a Grbl-compatible laser. A Raspberry Pi can host both machines with separate USB devices and workspaces.

Run locally with `cargo run --locked` and open `http://127.0.0.1:8080`. Set `MEGACUT_PORT` and `KERFBOUND_LASER_PORT` to the stable Linux device paths for your machines. `MEGACUT_DATA` selects the local data directory.

## Raspberry Pi updates

The browser's Softwareopdatering controls are intended for the systemd user service `kerfbound.service` on port 8080, with `KERFBOUND_MANAGED=1`. The user service must accept requests at `127.0.0.1:8080` for the post-restart check. Use `MEGACUT_BIND` and `MEGACUT_HOSTS` to configure the local addresses served by the application.

Release builds for the Pi use the Rust target `armv7-unknown-linux-musleabihf` and `rust-lld`. Publish the ARM binary as `kerfbound-armv7-linux` in a GitHub Release tagged `vMAJOR.MINOR.PATCH`, matching the Cargo package version. Kerfbound checks the published asset digest and verifies the version after restart.
