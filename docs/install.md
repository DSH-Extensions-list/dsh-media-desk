# Install Media Desk

![Media Desk idea wall](assets/hero-en-light.webp)

Media Desk is an English workspace for drafting, scheduling and reviewing Instagram, X and Reddit content. It requires DeepSeek Harness 0.2.1-rc.5 or newer in the 0.2.x series.

## Plugin Market

1. Open the plugin market in DeepSeek Harness and add a market index.
2. Paste `https://raw.githubusercontent.com/DSH-Extensions-list/dsh-media-desk/main/index.json`.
3. Open **Media Desk**, select **Install**, then open it from the sidebar.

## Desktop archive

1. Open the [latest English release](https://github.com/DSH-Extensions-list/dsh-media-desk/releases/latest).
2. Copy the URL of the attached `.tgz` file.
3. In **Plugins → Add plugin**, paste the URL and confirm. You can also download the archive and enter its absolute `file:` path.

## Web profile

1. Download the `.tgz` archive for your version.
2. From its directory, run `dsh plugin --profile web add "file:$PWD/dsh-media-desk-3.3.0.tgz"`, substituting the downloaded filename.
3. Restart `dsh web` and open **Media Desk** in the sidebar.
