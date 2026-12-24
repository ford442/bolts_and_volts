#!/usr/bin/env python3
"""Synthesize the sound effects in public/audio/ (jump.mp3 and land.mp3 are older, hand-made files).

Names match what the game requests (Game::dispatchEvents in cpp/src/Game.cpp) and the keys of public/audio/sfx.json,
which also holds each sound's gain, pitch jitter and voice limit (this script only writes the audio). The sounds are generated
from scratch (sine sweeps and filtered noise, fixed seed), so there is nothing third-party to license and a
re-run reproduces them. Edit the recipes below and re-run to retune.

    python3 scripts/gen_sfx.py

Requires numpy and an ffmpeg with libmp3lame on PATH.
"""
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "audio"
RATE = 44100
PEAK = 0.8  # about -2 dBFS, in line with jump.mp3 / land.mp3 (both peak near -1 dBFS)
rng = np.random.default_rng(1234)


def t_axis(seconds):
    return np.arange(int(RATE * seconds)) / RATE


def sweep(t, f0, f1):
    """Sine whose frequency glides exponentially f0 -> f1 over the length of `t`."""
    k = np.log(f1 / f0) / t[-1]
    phase = 2 * np.pi * f0 * (np.exp(k * t) - 1) / k
    return np.sin(phase)


def lowpass(x, cutoff):
    """One-pole low-pass; cheap and plenty for noise shaping."""
    a = 1 - np.exp(-2 * np.pi * cutoff / RATE)
    out = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc += a * (v - acc)
        out[i] = acc
    return out


def env(t, attack, decay):
    """Linear attack then exponential decay (time constant `decay`)."""
    return np.minimum(t / attack, 1.0) * np.exp(-t / decay)


def ground_pound():
    """Heavy thump: a fast low sine drop plus a short noise crack on the hit."""
    t = t_axis(0.5)
    body = sweep(t, 150, 42) * env(t, 0.004, 0.11)
    crack = lowpass(rng.uniform(-1, 1, t.size), 1800) * env(t, 0.001, 0.03)
    return 0.9 * body + 0.5 * crack


def hover():
    """Rising electric hum: a gliding tone with a fast tremolo under a soft whoosh of noise."""
    t = t_axis(0.55)
    tone = sweep(t, 220, 440) * (0.75 + 0.25 * np.sin(2 * np.pi * 28 * t))
    whoosh = lowpass(rng.uniform(-1, 1, t.size), 900) * 2.0
    swell = np.sin(np.pi * np.clip(t / t[-1], 0, 1)) ** 1.5  # fade in and out, no click
    return (0.6 * tone + 0.35 * whoosh) * swell


def switch():
    """Two quick rising blips (a 'zap-zap'), the second a fourth higher."""
    gap = np.zeros(int(RATE * 0.03))
    blips = []
    for f0, f1 in ((520, 880), (700, 1180)):
        t = t_axis(0.09)
        square = np.sign(np.sin(2 * np.pi * np.cumsum(np.linspace(f0, f1, t.size)) / RATE))  # bright, 8-bit
        tone = lowpass(square, 3500)  # a raw square rings and overshoots when mp3-encoded
        blips += [0.5 * tone * env(t, 0.002, 0.05), gap]
    return np.concatenate(blips)


def tone(t, freq):
    return np.sin(2 * np.pi * freq * t)


def respawn():
    """A glitchy power-down: a fast falling sweep under a burst of crackle."""
    t = t_axis(0.38)
    fall = sweep(t, 700, 90) * env(t, 0.003, 0.14)
    crackle = lowpass(rng.uniform(-1, 1, t.size), 2600) * env(t, 0.002, 0.07) * (np.sin(2 * np.pi * 40 * t) > 0)
    return 0.7 * fall + 0.5 * crackle


def payload_pickup():
    """A bright two-note chime, the second a fifth above the first."""
    notes = []
    for f in (660, 990):
        t = t_axis(0.16)
        notes.append((tone(t, f) + 0.3 * tone(t, 2 * f)) * env(t, 0.003, 0.09))
    return np.concatenate(notes)


def terminal():
    """Three quick data blips, a little brighter each time."""
    gap = np.zeros(int(RATE * 0.025))
    out = []
    for f in (880, 1100, 1320):
        t = t_axis(0.05)
        out += [lowpass(np.sign(tone(t, f)), 3200) * 0.5 * env(t, 0.002, 0.03), gap]
    return np.concatenate(out)


def plate():
    """A low mechanical clunk: a short sine drop plus a click."""
    t = t_axis(0.16)
    clunk = sweep(t, 240, 90) * env(t, 0.002, 0.05)
    click = lowpass(rng.uniform(-1, 1, t.size), 3000) * env(t, 0.0005, 0.008)
    return 0.8 * clunk + 0.6 * click


def door_open():
    """A servo whirr rising in pitch, ending in a soft latch."""
    t = t_axis(0.4)
    whirr = sweep(t, 160, 420) * (0.8 + 0.2 * np.sin(2 * np.pi * 45 * t))
    hiss = lowpass(rng.uniform(-1, 1, t.size), 1500) * 0.5
    swell = np.sin(np.pi * np.clip(t / t[-1], 0, 1)) ** 0.7
    return (0.6 * whirr + 0.3 * hiss) * swell


def door_close():
    """The same servo falling in pitch, ending in a firm thud."""
    t = t_axis(0.36)
    whirr = sweep(t, 420, 150) * (0.8 + 0.2 * np.sin(2 * np.pi * 45 * t))
    swell = np.minimum(t / 0.01, 1.0) * np.clip(1 - np.clip((t - 0.2) / 0.1, 0, 1), 0, 1)
    thud_t = t_axis(0.16)
    thud = sweep(thud_t, 130, 55) * env(thud_t, 0.002, 0.05)
    out = 0.55 * whirr * swell
    out[int(RATE * 0.2):int(RATE * 0.2) + thud.size] += 0.9 * thud[: out.size - int(RATE * 0.2)]
    return out


def cat_notice():
    """A short rising 'mrrow' alert: two quick up-glides with a vibrato."""
    parts = []
    for f0, f1 in ((520, 760), (640, 1000)):
        t = t_axis(0.11)
        vibrato = 1 + 0.04 * np.sin(2 * np.pi * 32 * t)
        parts.append(sweep(t, f0, f1) * vibrato * env(t, 0.006, 0.08))
    return np.concatenate(parts)


def cat_stun():
    """A wobbly falling 'bonk'."""
    t = t_axis(0.4)
    wobble = 1 + 0.5 * np.sin(2 * np.pi * 14 * t)
    return sweep(t, 760, 160) * wobble * env(t, 0.004, 0.16)


def collect():
    """A coin: two fast rising bright notes."""
    out = []
    for f, length in ((988, 0.06), (1319, 0.2)):
        t = t_axis(length)
        out.append((tone(t, f) + 0.25 * tone(t, 3 * f)) * env(t, 0.002, 0.09))
    return np.concatenate(out)


def write_mp3(name, samples):
    samples = samples / np.max(np.abs(samples)) * PEAK
    fade = min(int(RATE * 0.005), samples.size)
    samples[-fade:] *= np.linspace(1, 0, fade)  # never end mid-wave
    pcm = (samples * 32767).astype("<i2")
    with tempfile.TemporaryDirectory() as tmp:
        wav = Path(tmp) / f"{name}.wav"
        with wave.open(str(wav), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        mp3 = OUT / f"{name}.mp3"
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-codec:a", "libmp3lame", "-b:a", "96k", str(mp3)],
            check=True,
        )
    print(f"{mp3.relative_to(ROOT)}  {samples.size / RATE:.2f}s  {mp3.stat().st_size} bytes")


if __name__ == "__main__":
    write_mp3("ground_pound", ground_pound())
    write_mp3("hover", hover())
    write_mp3("switch", switch())
    write_mp3("respawn", respawn())
    write_mp3("payload_pickup", payload_pickup())
    write_mp3("terminal", terminal())
    write_mp3("plate", plate())
    write_mp3("door_open", door_open())
    write_mp3("door_close", door_close())
    write_mp3("cat_notice", cat_notice())
    write_mp3("cat_stun", cat_stun())
    write_mp3("collect", collect())
