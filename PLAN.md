# DSP Operator delivery plan

| Stage | Status | Remaining work |
| --- | --- | --- |
| 1–3. Offline editor | FusionAmp 1.51 projects, filters, measurements and file exchange | Tune with real driver measurements and reopen the project on another computer. |
| 4. WebHID | Serial matching, configuration reads and monitoring | Verify two physical boards and disconnection during transfer. |
| 5. Device settings | Playback controls and system settings with readback | Verify browser writes on hardware. Implement common EQ, channel filters and delay transfer. |
| 6. [Automatic correction](README.md#auto-eq) | Offline driver EQ and separate gain normalisation | Check real driver measurements and hardware. Add custom targets, alignment and crossover FIR. |

## 1. Build the project editor

Start with a stereo pair of FusionAmp 1.x modules. Use the documented
1.51 processing path as the first offline example. Model one to three outputs,
three presets, a common nine-section EQ and 15 biquads per output at
93,750 Hz. Keep firmware-specific limits in the profile.

Implement the static application, project files, channel assignments, preset
management, selective links and undo. Display the selected preset, signal
path and available filter sections together.

**Acceptance check**

Create the pair in a browser with no WebHID support. Link the woofer
delays, adjust only the right speaker's trim, duplicate a preset and undo
a linked edit. Save and reopen on another computer. The links, independent
trims and preset contents survive. Save a separate local browser copy and
reopen it after refreshing. Verify that cancelling a file save or exceeding
the storage quota preserves unsaved edits.

Start with an xx1 module and check that Crossover is hidden. In Config,
enable two and then three outputs. Confirm that blank names follow the
Woofer, Midrange, Tweeter order and that custom names, manual filters and
measurements stay on their numbered outputs. Disable an extra output and
undo the change across all presets. Check OEM, StereoDSP and user mixer
selection separately. Reopen a project with a serial reference,
signed mixer weights and limiter coefficients. Add a bench unit. Copy
selected settings, check the output mapping and remove a different module.
Undo and reopen the saved project. Check module identities, links and
measurement assignments.

## 2. Design filters and inspect the response

Implement gain, polarity, delay, peaking and shelving EQ, high-pass and
low-pass sections, cascaded crossovers and bypass. Plot magnitude, phase,
impulse and step for the selected section and complete path. Compare the requested response
with the one computed from the coefficients the device will receive.

**Acceptance checks**

- Link the [fourth-order Linkwitz–Riley crossovers](https://www.linkwitzlab.com/filters.htm#3)
  of both speakers. With ideal, aligned drivers, both branches are about
  −6.02 dB at the crossover and sum to 0 dB. Reversing one polarity produces
  a null there.
- Check that frequency fields start empty, one for xx2 and two for xx3.
  Enter `800` and `2000` Hz on an xx3 pair. Verify a flat acoustic target
  sum and aligned phases, including near 1265 Hz. Changing EQ, delay or
  polarity must leave the targets unchanged. With single BW2 enabled only
  for HP, expect 4/3/2 sections from low to high for **Extra low-pass**
  and 3/3/3 for **Extra high-pass**. **No correction** uses 2/3/1 sections
  and warns at −3.882 dB near 1265 Hz. For 200 and 2200 Hz, show the
  deviation without a warning.
- Clear one frequency. Check that the other split remains at the end of
  each affected bank. Assign CH3 to the sub and verify CH3 → CH1 → CH2.
- Check **Before crossover** against the measured driver plus EQ and
  **Full path** against the final LR4 target. The external sub handoff
  uses zero sections for natural BW2 or one for LR4.
  Replacing manual filters must preserve fixed sections. A capacity
  conflict on either speaker must leave the entire project intact.
- Keep magnitude, phase and the selected slot visible together. Drag a peak
  in frequency and gain, change Q, and confirm neighbouring points stay
  at their own values. Inspect an individual biquad and the full cascade.
- At 800 and 2000 Hz, both corrected LR4 arrangements must give the same
  summed impulse. The low band and sum settle at unity on a unit step.
  The mid and high bands settle at zero.
- In the 1.51 example a 1 ms request becomes 94 samples. Reject a sixteenth
  channel section and an unstable quantised biquad. The stock profile offers
  no FIR upload.
- Check filter stability and encoded words against the [reference vectors](tests/editor.test.mjs).

## 3. Exchange files and predict the acoustic response

Implement [file exchange](README.md#file-exchange)
and assign imported data to the appropriate speaker and driver. Overlay the
measured and predicted responses. Compare individual drivers with their
complex sum when phase and timing permit. Support FIR inspection without
requiring an FIR-capable board.

**Acceptance checks**

- Import REW measurements and filters, a WAV impulse and asymmetric FIR
  taps. Reopen the project without the source files. Check the curves, tap
  order, sample rate, relative timing and bypass states.
- Reimport exported files and compare values within the format's precision.
  Flag missing phase and unsupported filter types. Reject malformed files
  without altering the current project.
- Serve the built files from a static host. Complete stages 1–3 without
  a connected module, USB permission or a backend.

## 4. Connect the first stock FusionAmp and read its state

The [WebHID session](src/webhid.mjs) checks the selected interface and
serialises requests. The [FusionAmp driver](src/drivers/fusion-hid.mjs) defines
the only available queries. Identity, status and configuration use
`06 01`, `06 02` and `06 03`. Four 32-byte `65` reads cover the package
header, serial, Hypex name and OEM name. Build 50 is shared by 1.50 and
1.51. Their stored version words are respectively (1, 5) and (1, 51).

**Reference hardware** — FA503, PIC18F45K50, ADAU1450, stock 1.51,
NC502MP and three outputs. USB HID `04D8:FF89`, usage `FF00:01`,
unnumbered 64-byte reports in both directions. Identity, configuration
and status reads are verified in Chrome on one board.

**Acceptance check**

Follow [Connect a FusionAmp](README.md#connect-a-fusionamp) with the stock
board. Confirm the model and release, compare the serial to the label,
observe status and verify that connecting never sends settings. Assign
an unknown serial explicitly. Reconnect to a uniquely matching speaker.
Offer to open another matching browser project. Check that removing an
earlier module preserves the other sessions and their pending edits.
The PSC2 fixture shares the USB IDs and must fail its 32-byte interface
check before the first query. Bootloader, malformed, unsupported and
cancelled sessions cannot lead to a settings write.

## 5. Control, apply and verify on hardware

The [monitor](src/monitor.mjs) stages volume, master and channel
mutes, preset and its input for one physical module. A fresh identity,
configuration, package, serial and status check precedes the single
`05` command. Only bytes 2–4 and 6–22 carry settings. A matching status
and a separate `06 02` read must both agree. Unsolicited status uses the
same opcode without a transaction ID. Verification covers the requested
settings in RAM. The monitor reports actual input and applied level.

The [comparison](src/sync.mjs) tracks the last matching value per field,
module and serial. Project imports are undoable. Offline editing, external
status updates, copies and undo never trigger writes. Live applies only
explicitly edited power settings and pauses on a remote difference.

The [system dialogs](src/device-setup.mjs) keep power options (`05`) and
hardware (`66 01`) independent. Hardware commands carry only the defined
fields at 10–11, 13–17 and 20–61. The formatter argument is ignored. A
fresh `06 01` and `06 03` verify identity, channel count and the entire
hardware block, including all nine raw limiter words. The package and
serial must still match. No identification string, mixer bank or filter
write is part of this operation.

**Verification scope** — volume, standby delay and StereoDSP writes
have independent readback on the FA503 via HIDAPI. [Protocol tests](tests/webhid.test.mjs)
cover field masks, conflicts and failed verification. Browser writes,
module type, CH3, fan, input, preset, mute, audio output and persistence
across a power cycle still require hardware checks.

For common EQ and channel banks, work on one selected preset.
Compare project and device, back up readable data, preview
changes, write, read back and request activation. Repeat with two modules,
including independent operation when only one is connected.

**Acceptance checks**

- A one-field edit preserves unrelated remote changes. A late response,
  unsolicited meter report or disconnect never causes a second write.
- On the physical module, record a baseline, apply a known PEQ and delay,
  compare the measured change against the quantised prediction and restore
  the original settings. Verify persistence after a power cycle where claimed.
- Verify a linked change separately on both devices. Simulate loss of the
  second connection and demonstrate recovery without rewriting the first.

## 6. Fit a target curve

The offline [Auto EQ tests](tests/auto-eq.test.mjs) cover generated responses,
fixed and linked sections, measurement baselines and gain normalisation.
Check the quantised prediction against a new measurement after applying
the corresponding settings on hardware.

| Order | Work | Acceptance check |
| --- | --- | --- |
| 6a. PEQ | Fit driver response shape with peaks and shelves within the profile limits. | A constant level offset needs no filters. Reduce a broad peak with a superimposed narrow resonance. Flag dips beyond the boost limit. |
| 6b. Normalisation | Match average passband levels to the target. | Adjust channel gain independently of EQ shape. |
| 6c. Alignment | Align bands using measurements with shared timing. | Verify the complex sum through each split. |
| 6d. Crossover FIR | Derive phase compensation from the crossover configuration. | Compare the summed response using exported taps with the prediction. Check rate, length, headroom and delay against the profile. |

## Parallel work on custom firmware

The proposed interface needs agreement with the firmware project before
assigning packet layouts. A profile identifies the program independently
of its controller release.

| Operation | Required information |
| --- | --- |
| Identify | Board and controller revisions, protocol version, DSP program and parameter layout identifiers |
| Describe | Stable path names, rates, formats, units and capacities for the shared input FIR, crossover and output PEQs |
| Read | Preset, current revision, active values and saved revision |
| Stage | Expected revision, preset, named parameter, data length and offset, with acknowledgement of received portions |
| Activate | Check the complete staged set, report the new active revision or return the failing path and reason |
| Persist | Save an explicit active revision and report storage completion separately |

The profile maps named parameters to addresses in the DSP program.
Check the mapping against the program's symbol table before transfer.

**Acceptance check**

A reference program exposes the FIR before the split and a PEQ on each
output. Changing one output leaves its neighbours untouched.
A different program layout or processing rate invalidates stale transfers.

## Hardware checks by profile

| Target | Demonstration required before enabling the operation |
| --- | --- |
| PSC2 / DSP2W 1.5 | Verify the processing rate and channel order. Confirm that both halves of a flash row and the final preset activation are handled correctly. Interrupt a simulated upload between halves and show that the next session cannot resume on an unknown cursor. |
| FusionAmp 1.x | Compare a fresh status read and a one-field control edit against the reference codec. On a compatible build, verify common EQ integrity, channel coefficients and delay, then check data in storage separately from the reload request. |
| FusionAmp 5.x | Identify the active FIR mode and capacity. Verify coefficient order, lengths and bank boundaries with an asymmetric impulse. Keep ambiguous OEM layouts unavailable until the transfer and processing lengths are reconciled. |
| miniDSP 8x8 Kit | Capture the actual HID interface, identify the installed plug-in and validate a known routing matrix, input and output EQ, gain and delay. A project for a different plug-in must fail the compatibility check. |
| Modified modules | Check firmware and DSP identities together. Verify the advertised sample rates, parameter limits, updates and persistence against the corresponding build. |

Distinguish simulation, capture replay and hardware verification for each
model, firmware version and operation.
