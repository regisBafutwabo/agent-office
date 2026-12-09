# VR (beta)

You can walk through the office in a VR headset. This feature is in beta. Nobody has tested it on a real headset yet. We tested it only in an emulator. If you have a Meta Quest, please try it and tell us what happens.

- [What works](#what-works)
- [Use a Meta Quest](#use-a-meta-quest)
- [Try VR without a headset](#try-vr-without-a-headset)
- [Messages and what to do](#messages-and-what-to-do)
- [Tell us what happened](#tell-us-what-happened)
- [Help make VR better](#help-make-vr-better)

## What works

- **Enter VR** puts you in the aisle of the floor that you look at.
- You see the agents work at their desks. The name tag over each agent shows its status and what it does. In VR the name tags always show, also if you turned them off. Far tags are larger, so you can read them.
- To see which agents need you, look at your left controller. A small panel above it shows the floor that you are on, and the agents that wait for you, on all floors. When a new agent starts to wait, the controllers vibrate.
- To jump to a different spot, point a controller at the floor. Hold the trigger. A ring shows where you will go. Release the trigger to go there.
- To turn 30 degrees, push a thumbstick to the left or to the right. Push it again to turn more.
- To go to a different floor, go to the lift. Point a controller at the **Floors** button on the wall to the right of the lift doors. Push the trigger. A list of the floors opens in front of you. Point at a floor and push the trigger. The view goes black for a moment, then you are on that floor. The list shows the floor that you are on, and the floors where an agent needs you. **Rooftop** is at the top of the list.
- To go one floor up without the lift, push a thumbstick forward. To go one floor down, pull it back. The view goes black for a moment, then you are on the other floor, in the same spot. Up from the top floor is the rooftop. On the rooftop or at the bottom floor, the controller gives a short tap.
- When you go to the rooftop or come down from it, you arrive at the lift.
- To leave VR, use the menu button of the headset.

You can jump up to 10 m. You cannot jump into furniture or through the walls. If no ring shows, point at a different part of the floor.

The office does not move you smoothly. Smooth movement makes many people sick in a headset.

These do not work yet:

- You cannot answer a permission request in VR. Take off the headset to select **Allow** or **Deny**.
- You cannot see the side panel or the toasts.

To keep the headset fast, the office has no soft shadows in VR.

## Use a Meta Quest

A headset starts VR only on a secure address. The office listens only on your computer, and it does not use HTTPS. Thus the headset must open the office at `localhost`. A USB cable does this. No data goes over your network.

Only do these steps on a headset that you own. The headset keeps the office key in its browser.

You need:

- A Meta Quest with [developer mode](https://developers.meta.com/horizon/documentation/native/android/mobile-device-setup/) on.
- A USB cable that can send data.
- `adb`, the Android tool. On a Mac, run `brew install android-platform-tools`.

Do these steps:

1. Start the office with `npm start`.
2. Connect the headset to your computer with the USB cable.
3. In the headset, allow USB debugging.
4. On your computer, run `adb devices`. Make sure that the headset is in the list.
5. Run `adb reverse tcp:4747 tcp:4747`. The headset can now open port 4747 of your computer as `localhost`.
6. In the terminal of `npm start`, press Enter. The office shows a new link. The link starts with `http://127.0.0.1:4747/#code=`. It works one time, for one minute.
7. In the next minute, run `adb shell am start -a android.intent.action.VIEW -d '<the link from step 6>'`. The office opens in the browser of the headset. You do not have to type the key. The headset keeps the key for the next time.
8. In the headset, select **Enter VR**.

If you use the Mac app, the steps are not tested. Use `npm start`.

If you disconnect the cable, the headset cannot open the office. Do steps 2 to 5 again.

## Try VR without a headset

The [Immersive Web Emulator](https://github.com/meta-quest/immersive-web-emulator) is an extension for Chrome. It adds a fake Quest to your browser. Use it to check a change to VR.

1. Install the extension in Chrome.
2. Open the office in Chrome on your computer.
3. Open the developer tools. Select the **WebXR** tab.
4. Select **Enter VR** in the office.
5. Move the fake headset and controllers in the **WebXR** tab.
6. To jump, point the right controller at the floor. Hold its trigger button in the **WebXR** tab, then release it.
7. To turn, move the thumbstick of a controller in the **WebXR** tab to the left or to the right.
8. To change floors, point the right controller at the **Floors** button beside the lift. Push its trigger, then point at a floor and push the trigger again. Or move the thumbstick forward or back.
9. To see the "Needs you" panel, turn the left controller in the **WebXR** tab toward the headset.

The emulator uses the graphics card of your computer. A headset is much slower. Thus the emulator cannot tell you if the office is fast enough in a headset.

## Messages and what to do

| Message | What to do |
|---|---|
| VR opens only from a localhost address | Open the office at `localhost` or `127.0.0.1`. On a headset, use the USB steps above. |
| This browser cannot show VR | Open the office in the browser of the headset. Or use the emulator. |
| No VR headset found | Connect the headset with the USB cable. Then open the office in the browser of the headset. |
| The headset did not start VR | Put on the headset. Then select **Enter VR** again. |

## Tell us what happened

[Open an issue](https://github.com/regisBafutwabo/agent-office/issues) and tell us:

- The headset model.
- If VR started.
- If the view was smooth or not.
- If you felt sick.
- Which text was too small to read.

## Help make VR better

VR is in beta. We built it without a headset. If you have a VR headset, you can help to make it better. Pull requests are welcome. For example:

- Make the office fast enough on a real headset.
- Make the text easy to read.
- Make movement and turns comfortable.
- Make VR work on other headsets, such as Apple Vision Pro.

Read [CONTRIBUTING.md](../CONTRIBUTING.md) before you start. In your pull request, tell us which headset you tested on.
