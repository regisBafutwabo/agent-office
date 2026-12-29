# Open the office from other devices

You can see the office on your phone, tablet or TV, from anywhere. A Cloudflare Tunnel gives the office a secure public address, such as `https://office.example.com`. The office continues to listen only on your computer.

- [How it works](#how-it-works)
- [Before you start: privacy](#before-you-start-privacy)
- [Set up the tunnel](#set-up-the-tunnel)
- [Tell the office its address](#tell-the-office-its-address)
- [Connect a device](#connect-a-device)
- [Stop access](#stop-access)
- [Problems and what to do](#problems-and-what-to-do)

## How it works

```
phone, tablet or TV ──https──> Cloudflare ──tunnel──> cloudflared on your computer ──> 127.0.0.1:4747
```

- `cloudflared` is a small program from Cloudflare. It runs on your computer and opens a connection out to Cloudflare. You do not open a port on your router.
- Cloudflare Access asks each person to sign in before Cloudflare sends a request to your computer.
- The office knows a request that comes through the tunnel by its public address. It refuses requests to all other addresses.
- A device must also have the office key. It gets the key with a short code from your computer. The code works one time.

## Before you start: privacy

Read these points before you set up a tunnel:

- Cloudflare ends the encryption at its network. Thus Cloudflare can see the office traffic. This includes prompts, file names and the names of your projects.
- If **Customize → Show code in the war room and in reviews** is on, Cloudflare can also see your code. To keep code out of the traffic, turn off this option.
- A connected device can do all that the office on your computer can do. It can see the agents, and it can answer permission requests with **Allow** or **Deny**. Connect only devices that you own.
- Hooks do not go through the tunnel. Only your computer can make a code or change the public address.
- Do not share the debug logs of `cloudflared`, for example from `--loglevel debug`. These logs show the headers of each request, and the headers contain the office key. A person with the key can do all that a connected device can do.

## Set up the tunnel

You need a Cloudflare account and a domain that uses Cloudflare for its DNS. These steps use `office.example.com`. Use a name in your domain.

### 1. Install cloudflared

On a Mac, use Homebrew:

```bash
brew install cloudflared
```

For other systems, see [Cloudflare's downloads page](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/).

### 2. Log in

```bash
cloudflared tunnel login
```

A browser window opens. Select your domain. `cloudflared` keeps a certificate in `~/.cloudflared`.

### 3. Create the tunnel

```bash
cloudflared tunnel create agent-office
```

The command shows the ID of the tunnel, a UUID. It also writes the file `~/.cloudflared/<UUID>.json`. Keep this file private.

### 4. Protect the address with Cloudflare Access

We strongly recommend this step. Do it before step 6, so the address is never open.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), go to **Zero Trust → Access controls → Applications**.
2. Select **Create new application**.
3. Select **Self-hosted and private**.
4. Select **Add public hostname**.
5. Type `office` as the subdomain and select your domain.
6. Add a policy with the action **Allow**.
7. In the policy, add an **Include** rule with the selector **Emails**.
8. Type the email address that you use. Add more addresses only for people that you trust.
9. Select **Create**.

Cloudflare's guide has the full steps: [Publish a self-hosted application](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/).

> **Warning:** Without Access, all people that know the address can get to the code prompt of the office. The code still keeps them out. It has 8 characters and it works for 5 minutes. After 5 wrong codes from a device, that device must wait one minute. If many devices type wrong codes, no device can connect through the tunnel for one minute. Your computer can always connect. But with Access, Cloudflare stops them before they get to your computer.

### 5. Turn on Always Use HTTPS

The office refuses a request that came to Cloudflare in plain `http`, because the office key must not cross the internet without encryption. Tell Cloudflare to send all visitors to `https`:

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), select your domain.
2. Go to **SSL/TLS → Edge Certificates**.
3. Turn on **Always Use HTTPS**.

If you cannot find this option, go to **SSL/TLS → Overview**. Make sure that the encryption mode is not **Off**.

Cloudflare's guide has the full steps: [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/).

### 6. Send the address to the tunnel

```bash
cloudflared tunnel route dns agent-office office.example.com
```

This command adds a DNS record for `office.example.com`.

### 7. Write the configuration file

Make the file `~/.cloudflared/config.yml` with this text. Put your tunnel ID in place of `<UUID>`, and your user name in place of `<you>`.

```yaml
tunnel: <UUID>
credentials-file: /Users/<you>/.cloudflared/<UUID>.json
ingress:
  - hostname: office.example.com
    service: http://127.0.0.1:4747
  - service: http_status:404
```

- If you set `AGENT_OFFICE_PORT`, use that port in place of `4747`.
- Do not add `httpHostHeader`. The office uses the original address to know that a request comes through the tunnel.

### 8. Start the tunnel

To try the tunnel, start it in a terminal:

```bash
cloudflared tunnel run agent-office
```

To start the tunnel each time that you log in, install it as a service:

```bash
cloudflared service install
```

The service uses the files in `~/.cloudflared`.

On a Mac, some versions of `cloudflared` install the service without the words that start the tunnel. Then the log `~/Library/Logs/com.cloudflare.cloudflared.err.log` shows "Use `cloudflared tunnel run` to start tunnel" again and again. To correct this, add the missing words to the service file and load it again:

```bash
P=~/Library/LaunchAgents/com.cloudflare.cloudflared.plist
launchctl unload "$P"
for w in tunnel --config "$HOME/.cloudflared/config.yml" run agent-office; do
  /usr/libexec/PlistBuddy -c "Add :ProgramArguments: string $w" "$P"
done
launchctl load "$P"
```

## Tell the office its address

Do this one time, on the computer that runs the office.

1. Open the office.
2. Select **Customize**.
3. Under **Other devices**, select **Connect a device**.
4. Type the public address, for example `https://office.example.com`.
5. Select **Save**.

The office keeps the address in the file `public-url` in its data folder. The address must start with `https://`. It cannot be an address that your computer already uses for the office, such as `https://localhost:4747`.

You can also set the address with the setting `AGENT_OFFICE_PUBLIC_URL` before you start the office. Then the office uses that address, and **Connect a device** cannot change it.

## Connect a device

If you use Cloudflare Access, first go to the public address on the other device, and sign in to Access. Then do the steps that follow. The sign-in can take more time than the code lasts, and the sign-in page can lose the code that is in the link.

1. On your computer, open **Customize → Connections and privacy → Connect a device**.
2. The office shows a code, such as `ABCD-EFGH`, and a QR code.
3. On the other device, do one of these:
   - Point the camera of a phone or tablet at the QR code. Open the link that the camera shows.
   - Go to the public address. Type the code. Select **Connect**.
   - Send the link from **Copy link** to the device, and open it there.

A code works one time, for 5 minutes. To get a different code, select **New code**.

On a TV, type the code with the remote. Upper case or lower case is the same. The dash is not necessary.

The device keeps the office key in its browser. The next time, go to the public address. You do not need a new code.

## Add to the home screen

You can put the office on the home screen of a phone or tablet. Then it opens full screen, with the Agent Office icon and name.

- **iPhone or iPad:** In Safari, go to the public address. Select **Share**, then **Add to Home Screen**. Select **Add**.
- **Android:** In Chrome, go to the public address. Open the menu, then select **Add to home screen** or **Install app**.

On an iPhone or iPad, the office on the home screen does not use the storage of Safari. Thus it does not have the key, and it asks for a code the first time that you open it. Make a new code on your computer and type it. After that, the office on the home screen keeps its key.

If you use Cloudflare Access, the office on the home screen can show the Access sign-in page first. Sign in again there.

## Stop access

- **To close the public address:** delete the file `public-url` from the data folder. If you set `AGENT_OFFICE_PUBLIC_URL`, remove it and start the office again. The office then refuses all requests through the tunnel. In a second, it also closes the connections that devices opened through the tunnel.
- **To stop the tunnel:** stop `cloudflared`. To remove the service, run `cloudflared service uninstall`.
- **To sign out all devices:** quit the office. Delete the file `ui-token` from the data folder. Start the office again. This also signs out the browsers on your computer. Open the office again from the app menu. If you use `npm start`, press Enter in its terminal and open the new link.

The data folder is `~/Library/Application Support/Agent Office` on a Mac, and `~/.config/agent-office` on Linux.

## Problems and what to do

| What you see | What to do |
|---|---|
| A Cloudflare sign-in page | Sign in with an email address that your Access policy allows. If you opened a link from **Connect a device**, type the code after you sign in, or make a new code. |
| "That code didn’t work." | The code is wrong, used or more than 5 minutes old. Make a new code on your computer. |
| "Too many wrong codes. Wait a minute and try again." | This device typed 5 wrong codes, so it must wait one minute. Your computer shows "A device must wait a minute". Other devices can still connect. If many devices typed wrong codes, no device can connect through the tunnel for one minute, and your computer shows "No device can connect for a minute". Then type the code again. If you did not type the wrong codes, protect the address with Cloudflare Access (step 4). |
| An empty page, or "HTTP ERROR 403" | The office does not know its public address. Set it with **Connect a device**. Make sure that `config.yml` has no `httpHostHeader`. Make sure that **Always Use HTTPS** is on, and that the address starts with `https://`. |
| The office shows on the device but stops updating | Reload the page. Your Access sign-in can expire. Also make sure that **Network → WebSockets** is on for your domain in the Cloudflare dashboard. |
| The home screen shows a small picture of the page, not the Agent Office icon | Cloudflare Access can stop the device from getting the icon before you sign in. Sign in to Access in the browser first, then add the office to the home screen again. |
| "The office server sets this address when it starts" | `AGENT_OFFICE_PUBLIC_URL` is set. Change the address where you start the office. |
