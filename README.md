# DSP Operator

DSP Operator is a planned browser application for controlling, configuring
and tuning audio DSP modules over [WebHID](https://developer.chrome.com/docs/capabilities/hid).
The **first release** is a project and filter editor that works without
hardware. It covers a stereo pair of FusionAmp 1.x modules, manual filter
design, response plots and file exchange. The first hardware target is a
stock Hypex FusionAmp with an ADAU1450 running 1.x firmware.

The current page is a placeholder. See the [delivery plan](PLAN.md) for
milestones and acceptance criteria.

## Deployment

Ship a static site with no backend. Build tools and bundled libraries are
allowed. Run project editing, filter calculations, file conversion and device
communication in the browser. Keep project files, measurements and device
data local. Use HTTPS for deployment and localhost for development.

The editor must work without WebHID or USB permission. Test hardware access
in desktop Chrome and Edge. Opening the editor must never prompt for a device.

## System projects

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

## File exchange in the first release

| File | Behaviour |
| --- | --- |
| [REW measurement text](https://www.roomeqwizard.com/help/help_en-GB/html/file.html) | Read and write frequency, level and optional phase. Keep track of units and timing. An all-zero phase column may mean missing data. |
| REW filter text | Import supported filter types, frequency, gain, Q or bandwidth, and enabled state. Export a readable filter list. REW does not reload its filter text exports as native presets. |
| Impulse response WAV | Import and export a selected channel with its sample rate and time origin documented. Distinguish a measured response from a filter impulse. Make normalisation and any loss of timing explicit. |
| FIR coefficient TXT | Read and write one coefficient per line in time order. Require a rate when the file lacks one. Show tap count, response and compatibility with the chosen block. |

Preview the destination and report unsupported filters, invalid lines,
missing metadata or capacity conflicts before replacing anything. Keep
imported FIRs available for inspection and export even when the selected
stock module cannot run them. Never silently resample or normalise data.

## Controls by device capability

| Workflow | Required behaviour where supported |
| --- | --- |
| Operate | See the connected module, selected and active input, preset, requested and applied level, mute and faults. Change volume, mute, source and preset without disturbing other settings. |
| Monitor | Follow signal presence, input and output levels, clipping, temperature and fan status. Mark stale values after a disconnect. Label raw values when calibration is unknown. |
| Configure | Name channels and presets, assign inputs to outputs, set trims, routing, start-up volume, signal detection and standby behaviour. Expose limiter settings only within the profile's known limits. |
| Tune | Follow the actual signal path from input to output. Adjust common and channel EQ, crossovers, gain, polarity, delay and FIR. Show the resources each edit consumes and the remaining capacity. |

## Device support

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

## Manual tuning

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

## Automatic correction

After manual tuning has been verified on hardware, fit imported measurements
to a target curve. Start with PEQ, then support FIR and finally a combination
of both on capable profiles.

- Create or load a target curve. Choose the correction band, allowed boost
  and cut, available sections or taps, and which filters to keep fixed.
  Respect the crossover, operating range of each driver, gain headroom and
  latency budget. Leave deep cancellations uncorrected when the required
  boost exceeds the limit.
- Generate an editable proposal. Compare the original and predicted response
  with the target on the same frequency grid. Show residual error, peak boost,
  required attenuation, delay and resource use. Explain unmet constraints.
  Accepting a proposal is one undoable edit and sends no USB commands.

## Connection and state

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

## Applying changes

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
