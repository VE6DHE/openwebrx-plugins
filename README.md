# OpenWebRX+ plugins

Receiver plugins for [OpenWebRX+](https://github.com/luarvique/openwebrx):

| Plugin | What it does |
|---|---|
| [notch_filter](receiver/notch_filter/) | Manual notch, Auto (tone-tracking) notch and **Comb** notch that removes a whole row of evenly spaced whine/buzz tones |
| [rig_sync](receiver/rig_sync/) (+ [rig_bridge](rig_bridge/)) | Sync a real transceiver's frequency/mode with OpenWebRX+ via Hamlib (Follow or Two-way) |

## Install (local)

Copy the plugin folder(s) from `receiver/` into OpenWebRX+'s `htdocs/plugins/receiver/` and add to its `init.js`:

```js
Plugins.load('notch_filter');
Plugins.load('rig_sync');
```

Docker example:
```sh
docker cp receiver/notch_filter openwebrx:/usr/lib/python3/dist-packages/htdocs/plugins/receiver/
```

Browsers cache plugin files for up to an hour; press Ctrl+Shift+R after updating.

## License
MIT, see [LICENSE](LICENSE).
