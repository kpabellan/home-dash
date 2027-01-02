# Home Dash

A dashboard for self-hosted home services.

![Home Dash](assets/home-dash-sc.png)

## Features

- **Tile manager** – press <kbd>E</kbd> (or the pencil icon) to edit: drag tiles to rearrange, pull the corner handle to resize, use the gear to configure a tile, and the trash icon to remove it (with undo).
- **Boards** – group tiles into multiple boards (tabs). In edit mode, use <kbd>+</kbd> to add one and double-click a tab to rename it. Press <kbd>1</kbd>–<kbd>9</kbd> to switch boards.
- **Widgets** – clock (with world time zones), weather (hourly + 7-day), flood watch, rocket launches, search, calendar, notes, sounds, CPU, memory, storage, network, system overview, service health, service lists, service launchers and custom links.
- **Sounds** – play rain, lofi or any audio from your own server. Layer as many sounds as you like, each with its own volume, set a sleep timer, and schedule them (e.g. weekdays at 7:00 with a gentle fade-in). Works without an internet connection.
- **Flood watch** – for a road that floods when it rains (US only): whether it's likely to be under water now, when the water could arrive or clear, active weather alerts, and optional phone alerts.
- **Rocket launches** – a countdown to the next launch from the site nearest you, and the schedule after it. Also works for everything within 250, 500 or 1,000 miles, one launch site or the whole world.
- **Live metrics** – CPU, memory, disk and network throughput from the host running the dashboard, plus health checks and latency for every service.
- **Personalisation** – dark / light / auto theme, accent colour, background presets (including an animated aurora), solid colours, image URLs or your own uploaded image, plus dim/blur, tile opacity, glass blur, corner radius and grid density.
- **Command palette** – press <kbd>Ctrl</kbd>+<kbd>K</kbd> or <kbd>/</kbd> to jump to a service, run an action or search the web.

## Same dashboard on every device

Boards, tiles, notes, settings and your background image are saved on the server, so every device that opens the dashboard shows the same one. A change on one device appears on the others within a few seconds. Changes made on two devices at once are combined; if both changed the same thing, the last one saved wins, and notes keep both versions.

These stay separate on each device:

- which board is open
- the sounds in the player and their volumes
- whether [schedules](#schedules) play

**First time:** a device that already has its own layout asks before anything is replaced. Open the dashboard on the device whose layout you want to keep and choose **Use this one on every device**. Then choose **Use the shared layout** on the others. The same choices are in **Settings → Data**.

If the server can't be reached, open dashboards keep working, and changes are kept in the browser until it's back.

The layout is saved in `data/dashboard`, which git ignores. With Docker, keep that folder as a volume so it survives rebuilds; `docker-compose.yml` already does. Home Dash has no login, so anyone who can open the dashboard can read your notes and change the layout for every device. **Settings → Data → Export** saves a copy.

## Configuration

| Variable | Purpose |
| --- | --- |
| `OPENWEATHER_LATITUDE` / `OPENWEATHER_LONGITUDE` | Default location for the weather and nearby rocket launches. You can also pick a city in **Settings → General**. Weather uses [Open-Meteo](https://open-meteo.com/), so no API key is needed. |
| `DISK_PATHS` | Optional comma-separated mounts for the Storage widget, e.g. `Root=/,NAS=/mnt/nas`. Defaults to the drive the app runs from. |
| `STATUS_INTERVAL` | Optional seconds between health checks of each service. Defaults to `15`. |
| `SOUNDS_DIR` | Optional folder for the Sounds widget's audio files. Defaults to `data/sounds` in the app folder. |
| `FLOOD_NTFY_URL` | Optional [ntfy](https://ntfy.sh/) topic URL for Flood watch phone alerts. Anyone who knows it can read them, so treat it like a password. |
| `FLOOD_DIR` | Optional folder for Flood watch settings and reports. Defaults to `data/flood` in the app folder. |
| `DASHBOARD_DIR` | Optional folder for the layout every device shares. Defaults to `data/dashboard` in the app folder. |

Service health checks run on the server while anyone has the dashboard open, and each result reaches the browser the moment it's in, without polling. Any HTTP response below 500 counts as online, and self-signed certificates are accepted.

To avoid false alarms, a service is only shown as down after three failed attempts over a few seconds, with up to 8 seconds allowed for each. A down service is rechecked every 5 seconds, so it turns green again quickly. Check history lives on the server, so it survives a page reload. If every service fails at once, the health tile says Home Dash itself can't reach the network rather than listing them all as down.

## Proxmox cluster

Home Dash can show your whole Proxmox VE cluster: cluster-wide CPU, memory and storage, quorum, a tile per node with the last hour of history, every VM and container, and storage pools. It talks to the Proxmox API with a **read-only** API token, which stays on the server and is never sent to the browser.

### 1. Create a read-only API token

Run this in the shell of any node (cluster users and tokens are shared by every node):

```bash
pveum user add homedash@pve --comment "Home Dash (read-only)"
pveum acl modify / --users homedash@pve --roles PVEAuditor
pveum user token add homedash@pve dashboard --privsep 0
```

The last command prints the token secret **once**, so copy it. `PVEAuditor` can read everything and change nothing. `--privsep 0` makes the token inherit the user's permissions.

### 2. Configure Home Dash

Add these to `.env`:

```bash
PROXMOX_URL=https://192.168.1.10:8006,https://192.168.1.11:8006
PROXMOX_TOKEN_ID=homedash@pve!dashboard
PROXMOX_TOKEN_SECRET=<the secret from step 1>
```

- List one or more nodes. Any node can answer for the whole cluster; the others are fallbacks if it's down.
- Proxmox's default self-signed certificate is accepted. If your nodes have trusted certificates (for example behind your reverse proxy), set `PROXMOX_VERIFY_TLS=true`.

Restart the container, then open **Add widget → Create a Proxmox board** (or press <kbd>Ctrl</kbd>+<kbd>K</kbd> and run *Create a Proxmox board*). Individual widgets are also in the library under **Proxmox**.

### Running in a Proxmox LXC

- Docker inside an LXC needs the container's **nesting** and **keyctl** features enabled (*Options → Features*).
- The LXC must be able to reach the nodes on port 8006 (or wherever `PROXMOX_URL` points).
- The CPU, Memory, Network and Storage widgets in the **Metrics** category describe the machine running Home Dash. In an LXC that's the container itself. Use the **Proxmox** widgets for the cluster.

## Sounds

The **Sounds** widget plays audio files stored on the dashboard server, so nothing streams from the internet. Use **+ Add sound** to layer as many sounds as you like, for example a lofi mix and rain. Each one has its own volume slider, and the ✕ removes it, even while playing. Sounds loop, and long mixes pick up where they left off. Playback carries on while you switch boards or edit tiles.

### Adding sounds

- Upload files in **Settings → Sounds**, or copy them straight into the sounds folder. That's `./sounds` next to `docker-compose.yml`, or `data/sounds` when running without Docker. Copying is quicker for multi-hour recordings.
- Supported formats: MP3, M4A, AAC, Ogg, Opus, WebM, WAV and FLAC. M4A or MP3 plays in every browser.
- The file name becomes the title: `Lofi_Jazz.m4a` shows as *Lofi Jazz*.

To save audio you have the rights to use from a video page, [yt-dlp](https://github.com/yt-dlp/yt-dlp) with ffmpeg works well:

```bash
yt-dlp --no-playlist -x --audio-format m4a -o "sounds/%(title)s.%(ext)s" "<video url>"
```

### Schedules

In **Settings → Sounds → Schedule**, choose a time and the days, add the sounds to play with their volumes, then set an optional fade-in and stop time. **Use what's in the tile** copies the sounds and volumes you have set up right now.

If something is already playing when a schedule starts, the schedule joins in rather than replacing it. Its sounds fade in, a sound that's already playing moves to the schedule's volume, and everything else keeps going. A stop time then stops only the sounds that schedule added. Schedules run in the browser, so keep the dashboard open in a tab, for example as your start page, and keep the device awake.

Every device has the same schedules, but **Play schedules on this device** decides which ones play them. It starts out off on a device that joins the shared layout, unless that device was already playing schedules.

Browsers won't start sound on a page that hasn't been clicked since it loaded. If a schedule hits that, a **Play** button appears at the top of the page. To skip it, allow autoplay for the dashboard's address:

- **Chrome / Edge:** click the site icon in the address bar → *Site settings* → *Sound: Allow*. On a dedicated kiosk you can launch the browser with `--autoplay-policy=no-user-gesture-required`.
- **Firefox:** click the site icon in the address bar → *Autoplay: Allow Audio and Video*.
- **Safari:** *Settings for this website* → *Auto-Play: Allow All Auto-Play*.

## Flood watch

> Flood watch is an estimate from rain at the nearest airport and a map of the land. It can't see the road. Never drive through water, whatever the tile says.

Add the **Flood watch** widget, then set it up in **Settings → Flood**. Paste the road's location as `latitude, longitude`; the nearest airport rain gauge is found for you. It works in the US only.

### How it decides

A road at the bottom of a hill can stay under water long after the rain stops, so Flood watch follows the water instead of only adding up recent rain. It measures the low spot around the road from an elevation map, runs the last 14 days of measured rain and the 48-hour forecast through it, and works out when the water is over the road.

| Status | When |
| --- | --- |
| Flooding likely | The rain measured so far puts water over the road, or someone reported water that wouldn't have drained yet, even if the gauge is down. |
| Watch the road | It would be over the road if a bit more rain fell there than at the gauge (the gauge catching 70% of it) and the water was slow to go, either now or with the rain forecast for the next 12 hours. |
| Flooding unlikely | Neither, and every reading needed to say so is in: a current gauge, a current forecast, and no missing hours that could have flooded the road. |
| Status unknown | Something needed is missing: the gauge has been silent for 2 hours, an hour that matters or the forecast is missing, or the server stopped updating. Also when the gauge stays dry through heavy forecast rain, because it may have failed. |

A missing hour is treated as a possible cloudburst. After 12 hours it stops counting if the gauge was dry on both sides of it and no rain had been forecast around then.

Two numbers in **Settings → Flood** fit it to your road:

- **Rain that floods it** – how much rain first puts water on the road after a dry spell (0.3 in to start with).
- **Time to clear** – how long the water stays once a big storm is over (2 days to start with). The last shallow water is the slowest to go, so smaller floods last at least a day or so too.

**Water on road** and **Clear** correct the estimate straight away. They also save the time and the rain, so you can see how well those numbers fit. If the elevation map can't be loaded, or shows no low spot, a typical one is used.

The server checks every 10 minutes, even with no dashboard open. Measured rain comes from the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/request/download.phtml), the forecast and alerts from the [National Weather Service](https://www.weather.gov/documentation/services-web-api), and the elevation map, once per location, from the [US Geological Survey](https://www.usgs.gov/3d-elevation-program). None needs an API key.

### Your data

Settings and reports are saved in `data/flood`, which git ignores. With Docker, keep that folder as a volume so it survives rebuilds; `docker-compose.yml` already does.

Home Dash has no login, so anyone who can open the dashboard can see the road's name and change these settings. The location itself is never sent back to a browser. Don't expose the dashboard to the internet without something in front of it that asks for a password. If you use a reverse proxy, it must pass on the original host (in nginx, `proxy_set_header Host $host;`), or saving is refused.

### Phone alerts

Set `FLOOD_NTFY_URL` to an [ntfy](https://ntfy.sh/) topic with a hard-to-guess name, then start Home Dash again (with Docker, run `docker compose up -d`; a plain restart keeps the old settings). You get a message when the status changes: right away when it gets worse, after two checks when it gets better, and after an hour when it's unknown. Messages leave out the road's name.

## Rocket launches

Add the **Rocket launches** widget. It uses the same location as the weather, set in **Settings → General**, and picks the nearest site that has a launch planned. From Los Angeles that's Vandenberg. Sites right next to each other, like Cape Canaveral and the Kennedy Space Center, count as one.

To change what a tile shows, press <kbd>E</kbd> and use its gear:

- **Show launches from** – the nearest site, every site within a distance, anywhere in the world, or one site. The sites are listed from nearest to farthest with the number of launches planned.
- **Launches to list** – everything planned, or only launches with a date.

Times are in your device's time zone, and selecting a launch opens its page on [Space Launch Now](https://spacelaunchnow.app/). Most launches have no exact date until a few weeks before, so they're shown as what's known, such as *January* or *Jan–Jun*, without a countdown. An exact time can still be marked *Not confirmed*.

A rocket appears on its pad ten minutes before liftoff, and its engines light when the time comes. It takes off once the launch service reports the liftoff, so expect that to be a few minutes late. The drawing follows the rocket: Falcon 9, Falcon Heavy, rockets with side boosters and small rockets each have their own, and the rest share a plain one. In the hour before liftoff, **Watch** opens the official webcast, or other coverage if there isn't one. It changes to **Webcast live** once the stream starts. **Settings → Theme → Reduce motion** keeps the picture still.

The schedule comes from [Launch Library 2](https://thespacedevs.com/llapi) by The Space Devs, which needs no API key. It covers the next 100 launches worldwide, usually about a year ahead. Your server asks for it every 15 minutes while a dashboard is open, and up to every 2 minutes at liftoff. Every device shares the answer, and it never asks more than 13 times an hour because the service allows 15. Distances are worked out on your server, so your location isn't sent to the service.

## Adding Your Own Services

To add a new service to the Home Dash dashboard, you need to update the `services.json` file. This file stores the information for each service displayed on the dashboard, such as the service name, URL, icon, description, and whether the service is private or public.

### Steps to Add a Service:

1. **Locate the `services.json` file**. The file is located in the `src/data/` directory of your project. If it does not exist, create it in this location.

2. **Add a new service**: Each service is represented as an object within an array. Add your new service by following the format below:

```json
[
  {
    "name": "Service Name",
    "url": "https://your-service-url.com/",
    "icon": "/service-icons/service-icon.png",
    "description": "A brief description of what the service does.",
    "private": true,
    "group": "infrastructure"
  }
]
```

`group` is optional (`public`, `private` or `infrastructure`). It defaults to `private` or `public` based on the `private` flag. New services appear on your first board automatically, and changes to `services.json` are picked up without a rebuild.

## Running with Docker

Home Dash supports both **regular Docker** and **Docker Compose**.

### Using Regular Docker

1. Build the image:
   ```bash
   docker build -t home-dash .
   ```

2. Run the container:
   ```bash
   docker run -d --name home-dash -p 3000:3000 --env-file .env -v "$(pwd)/sounds:/app/data/sounds" -v "$(pwd)/data/flood:/app/data/flood" -v "$(pwd)/data/dashboard:/app/data/dashboard" home-dash
   ```

3. Stop and remove the container:
   ```bash
   docker stop home-dash && docker rm home-dash
   ```

### Using Docker Compose

1. Make sure Docker Compose is installed.

2. Build and start the container:
   ```bash
   docker compose up -d --build
   ```

3. Stop the container:
   ```bash
   docker compose down
   ```

### Cleaning Up Docker

To remove unused containers, images, and networks:

```bash
docker system prune -a
```

> Note: Ensure you have a `.env` file with any required environment variables before running the container.
