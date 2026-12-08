"""Stream a Windows recording device into an English translation session."""
import base64
import getpass
import json
import math
import os
import queue
import sys
import textwrap
import threading
import time
from array import array
from pathlib import Path

import sounddevice as sd
import websocket

FOLDER = Path(__file__).resolve().parent
OUTPUT = FOLDER / "captions.txt"
URL = "wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate"
RATE = 24000
BLOCK = RATE // 10
HOLD = 6


def write_caption(text):
    # OBS may briefly hold the destination open while reading it.
    temp = OUTPUT.with_suffix(".tmp")
    temp.write_bytes(text.encode("utf-8"))
    for attempt in range(10):
        try:
            temp.replace(OUTPUT)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.02)


class Captions:
    def __init__(self):
        self.current = ""
        self.changed = 0
        write_caption("")

    def append(self, delta):
        self.current += delta
        lines = textwrap.wrap(" ".join(self.current.split()), width=44)[-2:]
        trailing_space = " " if self.current[-1:].isspace() else ""
        self.current = " ".join(lines) + trailing_space
        write_caption("\n".join(lines))
        self.changed = time.monotonic()

    def expire(self):
        if self.current and time.monotonic() - self.changed >= HOLD:
            self.current = ""
            write_caption("")


def choose_device():
    devices = sd.query_devices()
    apis = sd.query_hostapis()
    options = {}
    for index, device in enumerate(devices):
        api = apis[device["hostapi"]]["name"]
        if device["max_input_channels"] and api in ("Windows WASAPI", "MME"):
            options[str(index)] = (index, api)
            print(f"  {index:2}  {device['name']} ({api})")
    if not options:
        raise RuntimeError("No recording devices. Check Windows Sound settings.")
    while True:
        choice = input("Input number (for OBS choose CABLE Output, preferably WASAPI): ").strip()
        if choice in options:
            return options[choice]
        print("Enter one of the input numbers listed above.")


def connect(key):
    socket = websocket.create_connection(URL, header=["Authorization: Bearer " + key], timeout=15)
    try:
        socket.send(json.dumps({"type": "session.update", "session": {"audio": {"output": {"language": "en"}}}}))
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            event = json.loads(socket.recv())
            if event["type"] == "session.updated":
                return socket
            if event["type"] == "error":
                raise RuntimeError(event["error"]["message"])
        raise TimeoutError("OpenAI did not confirm session setup.")
    except BaseException:
        socket.close()
        raise


def receive(socket, inbox, stopping):
    while not stopping.is_set():
        try:
            data = socket.recv()
            if not data:
                raise ConnectionError("OpenAI closed the session. Restart Live Captions to reconnect.")
            event = json.loads(data)
            if event["type"] == "session.output_transcript.delta":
                inbox.put(event["delta"])
            elif event["type"] == "error":
                raise RuntimeError(event["error"]["message"])
        except websocket.WebSocketTimeoutException:
            continue
        except Exception as exc:
            inbox.put(exc)
            return


def run():
    check = "--check" in sys.argv
    captions = Captions()
    device, api = choose_device()
    settings = sd.WasapiSettings(auto_convert=True) if api == "Windows WASAPI" else None
    socket = None
    stopping = threading.Event()
    inbox = queue.SimpleQueue()
    with sd.RawInputStream(device=device, channels=1, samplerate=RATE, dtype="int16",
                           blocksize=BLOCK, extra_settings=settings) as source:
        try:
            if check:
                print("Offline routing check. Play the OBS sample. Press Ctrl+C to stop.")
            else:
                key = os.environ.get("OPENAI_API_KEY") or getpass.getpass("OpenAI API key (hidden): ").strip()
                if not key:
                    raise ValueError("An API key is required for live translation.")
                # Drop audio captured during key entry and connection setup.
                source.abort()
                socket = connect(key)
                threading.Thread(target=receive, args=(socket, inbox, stopping), daemon=True).start()
                source.start()
                print("Connected. Play the source now. Press Ctrl+C to stop.")
            first_sound = None
            displayed_first = False
            last_meter = 0
            peak = 0
            while True:
                data, overflow = source.read(BLOCK)
                pcm = bytes(data)
                now = time.monotonic()
                level = max(map(abs, array("h", pcm)), default=0)
                peak = max(peak, level)
                if level > 393 and first_sound is None:
                    first_sound = now
                if now - last_meter >= 1:
                    db = f"{20 * math.log10(peak / 32768):.0f} dBFS" if peak else "silence"
                    print(f"Input peak: {db}     ", end="\r", flush=True)
                    last_meter, peak = now, 0
                if overflow:
                    print("\nInput overrun; a short piece of audio was dropped.")
                if check:
                    if level > 393:
                        if not captions.current:
                            captions.append("Audio OK - OBS caption routing check")
                        captions.changed = now
                else:
                    socket.send(json.dumps({"type": "session.input_audio_buffer.append",
                                            "audio": base64.b64encode(pcm).decode("ascii")}))
                    while not inbox.empty():
                        item = inbox.get()
                        if isinstance(item, Exception):
                            raise item
                        if item:
                            captions.append(item)
                            if not displayed_first and first_sound is not None:
                                print(f"\nFirst sound to first English text: {now-first_sound:.1f} s")
                                displayed_first = True
                captions.expire()
        finally:
            stopping.set()
            if socket:
                socket.close()
            write_caption("")


if __name__ == "__main__":
    try:
        run()
    except KeyboardInterrupt:
        print("\nStopped.")
    except Exception as error:
        print(f"\nCaption bridge stopped: {error}", file=sys.stderr)
        sys.exit(1)
