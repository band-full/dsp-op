# DSP Operator

DSP Operator is a browser-based project and filter editor for audio DSP
modules. It models **Hypex FusionAmp 1.51 on ADAU1450**, with one or more
modules, one to three outputs per module, three presets, manual tuning,
[Auto EQ](#auto-eq) and file exchange. The editor works offline. Optional
[WebHID](https://developer.chrome.com/docs/capabilities/hid) support shows
the configuration and live status of a stock PIC18 FusionAmp. Stock 1.51
also supports per-device playback controls and system settings.

## Run the editor

Serve the repository as static files. No build, package installation or
backend is required. From the project root run

```sh
python3 -m http.server 8765 --bind 127.0.0.1
```

Open [DSP Operator](http://127.0.0.1:8765/). The editor starts with an
xx2 stereo pair, flat EQ and manual crossovers. Choose **New project**
from the project name menu to select a different module family or load
an example. Editor changes stay in the project.

The import map in `index.html` loads all modules with one revision per
page load on localhost. Include new modules in that map and bump the
published revision when deploying a new version to a static host.

### Arrange the system

Use **+** beside the module tabs to add a speaker or a bench unit. The
arrow beside the selected module opens its actions. **Duplicate** creates
an independent copy of the three presets, settings and internal links.
Assign its serial separately. Measurements stay with the original module.
**Remove module** disconnects that module and removes its banks, links and
measurements. Undo restores project data. Reconnect USB separately.

To transfer a design, select the receiving module and choose **Copy
settings from…**. Choose a source, preset scope, settings and output
mapping. Use **Skip** for unused outputs. Copying a crossover requires the
same layout and order. The preview lists changed sections and levels.
Copies preserve the original coefficients and delays. The preview flags
different filter settings that produce identical DSP words. Copying is one project
edit. The receiving serial, measurements and physical device stay unchanged.

### Connect a FusionAmp

1. Use HTTPS or localhost in desktop Chrome or Edge, or Chrome 158+ on
   Android 17 QPR1 or later. On Android, search Settings for **HID** and
   allow Chrome to discover devices under **Human interface device access**.
   Click **Connect** and select one stock FusionAmp. If the picker does
   not appear, check **HID devices** in the browser's site settings.
   The app reads the board and selects a unique serial match in this
   project. The current preset and signal path stay selected when available.
   No settings are sent.
2. For an unknown serial, assign an available module, add a new module
   or create a project. A new module starts with flat EQ and the available
   system settings. If another browser project references this serial,
   you can open that project and connect to its matching module. Ambiguous
   or missing serials require a choice. A blank serial is session-only.
3. Repeat **Connect** for each board. A dot marks connected modules.
   Click the unplug icon next to a module name to disconnect just that
   board, even while editing another speaker. **Disconnect** is also
   available in the module menu and **Monitor**.
   New USB sessions start in **Offline** editing mode.
4. In **Config**, **Project profile** supplies the sampling rate and
   processor names. **USB device** shows the model decoded from the module
   code, reported output count, DSP firmware and controller build.
   **Compare & sync** opens when a
   connection reveals differences. The bottom bar shows the requested
   preset, active input, applied volume and differences per module.
   **Monitor** expands all boards side by side. **Editor** returns to the
   signal path. Status refreshes every half second while the page is visible.
   **Refresh** also reads the configuration and device labels. A change to
   CH3 on the same identified 1.51 board appears in the comparison.

On reload, the editor reads the serials of authorised FusionAmps if the
tab had connections to restore. It keeps only unique matches for those
connections and closes the others, including any board you disconnected.
Each session starts in **Offline**. Reloading never writes to the board
or imports changes automatically. If a board is missing, choose **Connect**.

If a background read times out, **Status stale** marks the last readings.
The session stays open and preserves pending edits. The app waits for any
outstanding USB send to finish, then skips one poll to let late replies
arrive. Device writes and Live pause until a successful read. Edits made
during the gap stay local. Review any differences before enabling Live again.

The monitor shows raw temperature and fan codes. Peak meters show 0 dB
at a raw value of 4096. The download icon exports up to 100 operation
timings and results per board without packet data, serial or project contents.
The timeout stage identifies a pending send or a missing reply. After a
disconnect, use **Last session log** in the module menu. The previous log
stays in memory until the next disconnect for that module or project close.

### Control a connected FusionAmp

1. In **Monitor**, check the speaker and serial. Controls require a recognised
   stock FusionAmp on 1.51. Channel mutes follow the physical outputs.
2. The top preset selector edits the project. Its underlines show controller
   requests, with teal for the selected module. Hover to see the module names.
   DSP activation is unverified. In a monitor card, **Use P2** stages a
   switch to editor preset 2, for example. Staging a switch clears the input
   draft for the previous preset. Choose the input, enter −96 to +18 dB in
   0.01 dB steps or use the slider, and set master or channel mutes.
   Review the changes above **Apply to device**. **Reset** discards the draft.
3. Apply to the selected speaker. The firmware may save volume, input and
   preset changes. A matching readback confirms the requested settings in
   controller RAM. The monitor separately shows the active input and applied
   volume. Persistence and acoustic output are unverified.

Pending edits stay with their USB connection. If the device preset or an
edited field changes externally, reset the draft and review the new values.
Unrelated settings are preserved from a fresh read. A timeout during an
initial or full read, a preflight check, a write or verification closes the
session. Reconnect to check the device. Writes are never retried automatically.

### Write system settings

**Compare & sync** shows project and device values together. The same
differences appear by their fields in **Config** and **Limiter**. The app
remembers the last matching value per module, serial and field in this
browser when storage is available. Start-up volume uses hundredths of a
decibel. A different change on both sides creates a conflict.

Choose **To project**, **To device** or **Skip** per row. Bulk actions
skip conflicts. Select each hardware write explicitly. Review the summary
and apply. A fresh read checks the selected values. Power and hardware
writes are verified separately. If a later operation fails, already verified
writes remain on the device. Imports commit together after verification.
Undo affects project edits only. Importing the output layout updates all
presets of that module. The module family, amplifier, bridge mode and each
physical limiter bank can be imported into the project only. Limiter
comparison uses the load, power rating and exact Q8.24 words. Softclip has
a separate sync row. EQ, routing, delays and mixer weights stay local.

**Offline** keeps project edits local while the monitor follows each board.
Explicit transfers and device controls remain available. Click **Offline**
on a connected module to enable **Live** for that session after resolving
power differences. **Apply · Live power** in **Config** also sends and
verifies the edited start-up, standby, detection and wake options. External
power differences pause Live. Hardware and softclip always require an
explicit transfer. Copies, undo, redo and preset selection never write USB.

For direct edits, expand **Direct device controls** under **Config**.
Use **Read again** to discard the draft and refresh the device. The download
button exports a local JSON snapshot of both groups, including the serial.

- **Power & options** sets a fixed start-up volume or recalls the last
  volume, sets the standby delay and mode, and controls signal detection,
  wake on line and soft clipping. The controller saves changes after a
  delay. Keep power connected. Verification checks the controller's RAM.
- **Hardware** changes the module type, CH3, StereoDSP and fan enable flag.
  The configured amplifier determines the first one or two banks. An xx1
  with CH3 enabled reports two outputs, CH1 and CH3. Module type alone
  cannot enable CH2. StereoDSP is independent of the OEM type. The OEM
  mixer also needs a separate route and weights, which stay untouched.
  This operation rewrites the hardware block in EEPROM. The amplifier,
  setpoints, limiter words and driver ratings are preserved. Some changes
  require DSP start-up to take effect.

**Use project** previews supported settings from the selected project
module. A family such as xx2 cannot identify an exact stock model. Choose
it explicitly when leaving OEM. Review the differences and select
**Write & verify** for the open group only. The app reads the board again
and checks the result, including unchanged fields. **Previous** previews
the values changed by the last successful write while the dialog is open.
Writing those values back requires a separate **Write & verify**.

### Set up a speaker

1. Select the module and preset in the two top bars. **Config** holds
   module-wide settings, including an optional serial reference copied from
   the label. Device identity remains unknown offline. **Module family**
   sets the standard output count. Enable extra channels explicitly under
   **Active outputs**. This affects all presets on the selected module.
   Disabling an output removes its automatic splits and excludes it from
   the sum. Its manual EQ, levels, links and measurements stay on that output.
2. **Input** assigns a source. To mix digital channels, enable OEM and
   StereoDSP in **Config**, then select **User mixer** in **Input**.
   Each output has two signed weights per preset. The device preview uses
   steps of 1/256. Analog inputs use the mono path.
3. **Common EQ** affects all outputs on this module. Select a named output
   to adjust its own EQ. Leave output names blank in **Config** for automatic
   labels. Two outputs use Woofer and Tweeter. Enabling a third changes
   output 2 to Midrange and labels output 3 Tweeter. A typed name stays
   with its physical output until you clear it.
4. **Levels & delay** groups output gain, delay, polarity, links and master
   controls. Use the test signal below the graph for left, right or identical
   inputs through the mixer and master. **EQ · unity input** isolates tuning
   from the listening volume. **Limiter** edits module-wide settings.
   The lowest detector gain applies to every channel.
5. Apply or reset panel previews before switching panels. Slot and level
   edits take effect directly in the project. Undo restores linked edits
   and crossover changes as single operations.

### Set the FusionAmp limiter

Select **Limiter** and choose the configured amplifier and bridge mode.
The output count alone cannot identify the amplifier. Set the driver
impedance (default 4 Ω), then edit the threshold in watts or volts RMS.
Changing the amplifier, bridge mode or load changes the displayed power
for the same DSP threshold. CH3 uses its own scale, including on an
extended xx1. In bridge mode CH2 uses CH1's load.
Power is an estimate based on nominal impedance. A high DSP threshold can
give an equivalent power well above the amplifier rating.

**Monitor → Limiter** shows the last configuration read. A new module
created from a stock 1.51 device imports its supported limiter settings.
For an existing module, **Load device limiter** previews all three banks
from the last read. Use **Refresh** in Monitor first if needed. Max power
is a separate stored rating. Click a highlighted rating to recalculate
that channel's threshold. **Apply to project** leaves the device untouched.

**Link times** applies attack and release edits to all visible channels.
The project keeps full-precision coefficients. Monitor shows the times
derived from the device words. If a time appears as a dash, use
**DSP coefficients** to inspect or edit the value directly.

### Set up a crossover

**Crossover** shows one frequency per adjacent pair of bands. Leave it
blank for manual EQ. Enter a frequency in Hz to preview the acoustic
targets, then choose **Apply to project**. **Also apply to** links the
split frequencies across modules with the same output layout.

| Active outputs | Band order | Example splits |
| --- | --- | --- |
| 1 | Woofer | Use the output EQ |
| 2 | Woofer → Tweeter | 2000 Hz |
| 3 | Woofer → Midrange → Tweeter | 800 and 2000 Hz |
| 3 with CH3 as sub | Subwoofer → Woofer → Tweeter | 80 and 2000 Hz |

Choose the CH3 role in **Config**. It sets the acoustic order in the project.
The subwoofer uses CH3 → CH1 → CH2. Manual EQ, names and measurements stay
on their numbered outputs. Only splits between unchanged neighbours survive
a layout change.

**Target sum** adds the complex acoustic targets. Project EQ, output levels,
delays and measurements have no effect on this graph. With two LR4 splits,
choose **3-way correction**.

| Mode | Lowest band | Highest band |
| --- | --- | --- |
| Extra low-pass (default) | Add LP4 at the upper split | Add an all-pass at the lower split |
| Extra high-pass | Add an all-pass at the upper split | Add HP4 at the lower split |
| No correction | Keep the lower split only | Keep the upper split only |

Both corrected layouts align the phases for a flat target sum. Without
correction, the plot footer shows the largest departure from 0 dB over
20 Hz–20 kHz and warns above ±0.5 dB. This check excludes the external
subwoofer handoff. Click a lock in EQ to edit a split. An occupied section
blocks the edit for the whole pair.

**Apply single BW2 stage only** defaults to on for the high-pass side and
off for the low-pass side. With it on, the driver and EQ supply one BW2.
The fixed BW2 completes the LR4 target. With it off, both stages are fixed.

1. Import a driver measurement in the output EQ. Adjust **Offset** to align
   its reference level with the target.
2. Select **Before crossover**. Match **Driver + EQ** to the dashed
   **BW2 target**. Without a measurement, only the electrical EQ is shown.
3. Switch to **Full path** to compare **Predicted** with the acoustic target.

For an external sub, enter the woofer's lower frequency. **BW2 · natural**
sets a target without using a DSP section. **LR4 · one BW2** adds one fixed
high-pass to the natural BW2. The external sub is outside the module sum.

### Tune while viewing magnitude and phase

- The two plots share one frequency axis and cursor. The legend toggles
  curves. **Sum** assumes ideal, aligned drivers. **Design** overlays the
  unrounded response. Use the biquad selector for one section or all of them.
- Click a row number or a point to select a section. A point shows its
  own frequency and gain, with frequency-only filters at 0 dB. Drag the
  point, drag either side handle for Q, or scroll over the point.
  Hold Shift for finer adjustments. Double-click empty space on the upper
  plot to place a peak into the selected free slot or the first available one.
- Each bank shows all physical slots. Editing a number in a Unity row
  creates a peak. The type menu resets a slot to Unity. Bypass retains
  its parameters. LR4 requires two consecutive slots. Resetting a slot
  leaves the addresses of neighbouring filters unchanged. Each row of
  an LR4 pair shows the response of one BW2 when selected.
- Use the chain icon to link one parameter across paths. The selected
  path supplies the initial value. Select **Import** on the output to
  add a measurement. Set its level offset and indicate whether it was
  measured through the current signal path. An acoustic sum requires
  phase, a common position and shared timing for all active outputs.
- With a measurement selected in **EQ**, choose **Smoothing** below the
  graph. The selected width is the half-height width of a Hann window in
  octaves. The graph and cursor average dB on a logarithmic frequency grid
  after calculating each measured or predicted curve, including the acoustic
  sum. **Off** shows the original detail. Phase, impulse and step responses,
  filter curves and exported data stay unchanged.

### Auto EQ

1. Select an output and show a driver measurement. **Auto EQ** uses that
   measurement or prompts for a TXT/FRD response or measured WAV impulse.
   If recorded through the current filters, select that option on import.
2. Choose **Full** to include the fixed crossover and match its final
   acoustic target. **Before** fits the driver to flat or to the remaining
   BW2 slope. Without a configured split the target is flat.
3. Set **From** and **To** to the usable measurement range. The highlighted
   band also respects **Target floor** on the final response (default
   −24 dB) in either view. Set the maximum number of new sections, Q,
   boost and cut. Boost and cut limit the new correction across 20 Hz
   to 20 kHz, including the combined effect of all proposed sections.
4. Choose **Fit EQ**. Compare **Current** and **Proposed** with **Target**.
   **Correction** shows only the new filters. The graph aligns each response
   to the target by its median deviation in dB. Channel gain stays fixed.
   Adjust Hz, dB or Q in the proposed rows to update the preview.
5. **Apply EQ** fills free slots in this preset and output. **Undo** removes
   the whole proposal. All existing sections, including bypassed and linked
   filters, are held fixed on each run. **Stop** and **Cancel** discard the
   proposal. No filter or gain changes are sent to USB.

The [fitter](src/auto-eq.mjs) minimises mean absolute error in dB on a
logarithmic grid, adding peaks and shelves and refitting the proposed
sections together. It stops when the next section improves the mean by
less than 0.001 dB. **Smoothing** starts at **Off** independently of the
editor display. It applies to the complete residual during fitting.
The error readouts use the raw measurement. The electrical peak includes
common EQ, output gain and the full crossover at unity input.

To match levels after applying filters, reopen **Auto EQ → Normalize**.
Enter the desired reference in the same units as the measurement including
its offset. For example, enter 85 for a target of 85 dB SPL with zero
offset. **Apply gain** adjusts the output trim using the mean deviation
in the selected portion of the final target's −3 dB passband. Linked
gains follow. This is a separate undoable edit.

### Inspect impulse and step responses

Switch **Magnitude + phase** to **Impulse + step**, **Impulse** or **Step**.
The cursor reads signed amplitudes on a shared time axis. Each plot uses
one scale for all visible curves. Toggle curves in the legend to isolate
a band or the sum.

**Crossover** shows ideal acoustic targets. **EQ** includes the selected
processing stages, gain, polarity and delay. The step response accumulates
the impulse from the first sample, including samples before time zero.
WAV and FIR data keep their sample rate and origin. A **≈** marks a
band-limited reconstruction from complex frequency data. Measurements
without phase appear only in the frequency view.

**Auto** is the default below the plot. Swipe horizontally with two fingers
or drag to pan. Pinch or turn the mouse wheel to zoom. A swipe keeps
panning through inertia and ignores vertical movement. Hold Shift while
zooming to scale just the amplitude of the plot under the cursor.
Double-click to reset. If a smooth wheel is mistaken for a swipe, select
**Mouse**. Choose **Trackpad** to ignore all vertical scrolling. The browser
remembers the selection.

### Enter biquad coefficients

Choose **Biquad** in Common EQ or an output EQ. Edit the values or paste
one row per section. Extra rows need consecutive free slots. Use
**Import → Biquad coefficients** for files. FusionAmp expects **93,750 Hz**.

| Input | Coefficient order | Denominator |
|---|---|---|
| Standard (SigmaStudio, default) | `b0 b1 b2 a1 a2` | `1 + a1 z⁻¹ + a2 z⁻²` |
| Inverted feedback (miniDSP) | `b0 b1 b2 a1 a2` | `1 − a1 z⁻¹ − a2 z⁻²` |
| SOS (MATLAB / SciPy, automatic) | `b0 b1 b2 a0 a1 a2` | `a0 + a1 z⁻¹ + a2 z⁻²` |

For a miniDSP export from REW, select **Inverted feedback**. The editor
recognises six-value rows automatically and normalises them by `a0`.
The project and Q8.24 preview use the Standard convention.

Enter coefficients **before output gain and polarity**. The first section
of each output scales `b0 b1 b2` by the signed gain before rounding.
Bypassing that filter preserves the gain and polarity. If the imported
values already include both, set the output to 0 dB and normal polarity.

**Export** writes unrounded SOS rows before gain, polarity and delay.
LR4 uses two rows. Empty and bypassed sections export as unity. Save the
project to retain filter types, bypassed settings and links.

### Save and reopen

**Save** lets you choose a file in browsers supporting the
[file picker](https://developer.mozilla.org/en-US/docs/Web/API/Window/showSaveFilePicker)
or name a project in [local storage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage).
Subsequent saves use the chosen location. The arrow beside Save opens
**Save as**. **Open** lists local projects and offers a file chooser.
Use Ctrl or Command with S, Shift+S or O.

Reloading the tab reopens the saved browser copy and restores the selected
module, preset, output and editor panel. For a file, the tab keeps its last
saved contents if they fit in session storage. Choose a destination again
on the next save. Reopen large files with **Open**. Save any edits you
want to keep before reloading.

Browser copies belong to this site and browser profile. Clearing site data
removes them. Use a file for larger measurements or to move between machines.
**Download a copy** saves a `.dspop` file with all modules, presets,
measurements, links and targets. It leaves the save destination unchanged.

## Processing limits

The [filter model](src/dsp.mjs) uses the [Audio EQ Cookbook](https://www.w3.org/TR/audio-eq-cookbook/).
The [FusionAmp profile](src/profiles/fusion.mjs) lists the device limits.
The [driver](src/drivers/fusion.mjs) models Q8.24 coefficients and
whole-sample delays for the device preview. Delay is limited to 48 ms for
one or two active outputs and 32 ms for three. The model covers linear
processing only, excluding clipping, dynamics and the physical amplifier.
WAV input supports PCM 16/24/32 and float32 up to 2,097,152 frames per
channel. WAV output is mono float32. FIR files are for inspection and export.

## Product requirements

The [delivery plan](PLAN.md) tracks support and acceptance checks for the
requirements below. Run `node --test tests/*.test.mjs` with Node.js 22 or
newer to check the editor and simulated devices.

### System projects

- Build a system from modules. Each module follows its profile's signal path.
  Show the selected preset and the route from the input through shared
  processing, crossover and individual outputs.
- Create, save and reopen one versioned project for the entire system.
  Keep profile versions, module roles, channel assignments, presets, links,
  filter parameters, coefficients, measurements and target curves together.
- Identify each logical module by its role in the project. Bind it to a
  physical device when connecting. If two identical boards cannot be told
  apart, ask the operator to identify them before writing. Never infer left
  and right from connection order.
- Link selected parameters across channels or modules. For example, share
  the woofer crossover frequency between speakers while keeping each
  speaker's trim and delay independent. Show affected paths before making
  the link. Undo a linked edit as one action. Unlinking retains current values.
- Check a shared edit against every affected profile. Report conflicts
  before applying it to any member. Encode values independently at each
  target's sample rate and precision.
- Support undo, redo, preset duplication and comparison. Opening a file,
  switching the editor's preset and undoing edits affect only the project.
  Reopening a project must reproduce the same curves and encoded values.
  Explain incompatible files without overwriting the current project.

### File exchange

| File | Behaviour |
| --- | --- |
| [REW measurement text](https://www.roomeqwizard.com/help/help_en-GB/html/file.html) | Read and write frequency, level and optional phase. Keep track of units and timing. An all-zero phase column may mean missing data. |
| REW filter text | Import supported filter types, frequency, gain, Q or bandwidth, and enabled state. Export a readable filter list. REW does not reload its filter text exports as native presets. |
| Biquad text | [Enter, paste or import SigmaStudio, miniDSP or SOS coefficients](#enter-biquad-coefficients). Export the bank as normalised SOS. |
| Impulse response WAV | Import and export a selected channel with its sample rate and time origin documented. Distinguish a measured response from a filter impulse. Make normalisation and any loss of timing explicit. |
| FIR coefficient TXT | Read and write one coefficient per line in time order. Require a rate when the file lacks one. Show tap count, response and compatibility with the chosen block. |

Preview the destination and report unsupported filters, invalid lines,
missing metadata or capacity conflicts before replacing anything. Keep
imported FIRs available for inspection and export even when the selected
stock module cannot run them. Never silently resample or normalise data.

### Controls by device capability

| Workflow | Required behaviour where supported |
| --- | --- |
| Operate | See the connected module, selected and active input, preset, requested and applied level, mute and faults. Change volume, mute, source and preset without disturbing other settings. |
| Monitor | Follow signal presence, input and output levels, clipping, temperature and fan status. Mark stale values after a disconnect. Label raw values when calibration is unknown. |
| Configure | Name channels and presets, assign inputs to outputs, set trims, routing, start-up volume, signal detection and standby behaviour. Expose limiter settings only within the profile's known limits. |
| Tune | Follow the actual signal path from input to output. Adjust common and channel EQ, crossovers, gain, polarity, delay and FIR. Show the resources each edit consumes and the remaining capacity. |

### Device support

A **profile** describes a board, its controller firmware and the active DSP
program or plug-in. It defines the signal path, channel assignments, sample
rates, parameter limits and supported operations. The table lists engineering
targets. Hardware verification is tracked per operation and firmware version.

| Target | What the profile must account for |
| --- | --- |
| Hypex PSC2 / DSP2W, ADAU1701 | The 1.5 reference has four presets and two paths with 13 biquads each. Its preset writer updates flash in pairs of reports. The shared FIR in the DSP program has no coefficient slots in this preset format. |
| Hypex FusionAmp, PIC18 / ADAU1450 | Resolve the model, output count and firmware variant. Separate everyday controls, common EQ and channel filters. The examined stock 1.33–1.51 firmware does not advertise FIR upload. |
| Hypex FusionAmp, PIC32 / ADAU1452 | Check FIR support, lengths and input versus output mode for the active preset. In 5.82 the individual live delay and biquad commands are rejected. |
| miniDSP 8x8 Kit | Confirm the board revision and installed plug-in. The [manufacturer's guide, §1.4](https://www.minidsp.com/images/documents/miniDSP%2010x10%20Hd%20and%208x8%20kit%20User%20Manual.pdf#page=9) distinguishes the 8x8 plug-in at 48 kHz from the 2x8 plug-in at 96 kHz. Routing, filter counts and delay limits depend on that choice. |
| Custom firmware | Identify the protocol and DSP program independently of the board name. Support the modified FusionAmp's common FIR before the crossover and per-channel PEQ. Enable per-band FIR only where provided. |

### Manual tuning

- Allow precise numeric entry with units. Update magnitude and phase plots
  for the selected filter, channel and complete linear signal path as values
  change. Label the design, quantised prediction and measured data separately.
  Include polarity and delay when summing drivers.
- Associate each measurement with the speaker, output, listening position
  and settings used for the measurement. Account for filters already active
  during capture. Require a common time reference for a coherent acoustic
  sum. Magnitude-only data remains useful for level matching.
- Use the processing rate of each block for frequency and delay calculations.
  Show delay in samples and time, including the value after rounding.
  Stock FusionAmp uses 93,750 Hz. A custom program may use a different rate
  or several rates in the same path.
- Keep design parameters and encoded coefficients separate. When the module
  only returns coefficients, preserve them exactly. Leave the original filter
  type, frequency and Q unknown unless they can be recovered reliably.
- Validate routing, section counts, tap lengths, frequency limits, numerical
  range and pole stability **after quantisation** during editing and before
  transfer. Identify the offending preset, channel and parameter. Never
  silently clip coefficients, truncate taps or replace unknown filters.

### Automatic correction

Evaluate [Auto EQ](#auto-eq) proposals with the same quantised path as
manual edits. Verify predictions on measured drivers. Custom target
files, automatic alignment and crossover phase compensation remain planned.

### Connection and state

- Open the [device chooser](https://developer.mozilla.org/en-US/docs/Web/API/HID/requestDevice)
  on user request in a secure context. Explain missing WebHID support,
  access failures and disconnection. Cancelling leaves the project intact.
- Check the HID collection, report IDs and sizes before asking for identity.
  PSC2 1.5 and early FusionAmp share `04D8:FF89` and use 32-byte and 64-byte
  reports respectively. Their control packets have different layouts.
  An unrecognised device, bootloader or diagnostic application must never
  receive audio settings.
- Read available state on connection. Show which values came from the
  device, which are local edits and which the protocol cannot read.
  Keep unsolicited meter updates independent of pending edits and commands.
- Track read, live change, persistent write, activation and verification
  separately for each operation. Explain unavailable actions in terms of
  the detected hardware, firmware, mode or access restrictions.
- Allow local export of a bounded diagnostic log with profile, operation,
  timing and error details. Exclude project contents and serial numbers by
  default.

### Applying changes

1. Check the target, active preset and current settings again before a write.
   Surface conflicts with changes from the front panel or remote. Preserve
   untouched settings and never echo telemetry or one-shot commands.
2. Show the affected channels, banks and persistence before overwriting a
   preset. Allow a backup of all readable data and disclose any gaps.
3. Serialise exchanges per device. Respect the profile's write boundaries,
   activation sequence and required mute state. A failed transfer must
   never trigger an automatic unmute or a blind retry.
4. Report exactly what succeeded. Distinguish a command acknowledgement,
   matching readback, storage verification and DSP activation. If the
   connection drops, mark the affected data uncertain, discard queued
   writes and require a fresh read before further changes.
5. For a group operation, check all intended targets first. Show progress
   and outcome per module. If the left module succeeds and the right one
   disconnects, keep the left result, flag the pair as out of sync and
   offer a new comparison with the right module after reconnection.
