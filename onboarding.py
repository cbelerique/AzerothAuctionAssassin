#!/usr/bin/python3
"""Interactive first-run setup wizard for AzerothAuctionAssassin.

Walks a new user through:
  1. checking/installing required Python packages
  2. registering + validating Blizzard API credentials
  3. creating a Telegram bot and auto-detecting the chat ID
  4. picking a WoW region
  5. writing AzerothAuctionAssassinData/mega_data.json
  6. adding a first item threshold to snipe
  7. optionally running a one-shot test scan

Run with: python onboarding.py
"""
import json
import os
import subprocess
import sys
import time

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "AzerothAuctionAssassinData")
MEGA_DATA_PATH = os.path.join(DATA_DIR, "mega_data.json")
DESIRED_ITEMS_PATH = os.path.join(DATA_DIR, "desired_items.json")

VALID_REGIONS = ["NA", "EU", "NACLASSIC", "NASODCLASSIC", "EUCLASSIC", "EUSODCLASSIC"]
REQUIRED_PACKAGES = ["requests", "tenacity"]


def _prompt(label, default=None):
    suffix = f" [{default}]" if default else ""
    value = input(f"{label}{suffix}: ").strip()
    return value or default or ""


def _yes(label, default_yes=True):
    suffix = "[Y/n]" if default_yes else "[y/N]"
    answer = input(f"{label} {suffix}: ").strip().lower()
    if not answer:
        return default_yes
    return answer in ("y", "yes")


def _load_json(path):
    if os.path.exists(path):
        with open(path) as f:
            content = f.read().strip()
            return json.loads(content) if content else {}
    return {}


def _save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        json.dump(data, f, indent=2, sort_keys=True)
        f.write("\n")


def check_dependencies():
    print("\n--- Checking Python packages ---")
    missing = []
    for pkg in REQUIRED_PACKAGES:
        try:
            __import__(pkg)
        except ImportError:
            missing.append(pkg)

    if not missing:
        print("All required packages are already installed.")
        return

    print(f"Missing: {', '.join(missing)}")
    if _yes("Install them now with pip?"):
        subprocess.check_call([sys.executable, "-m", "pip", "install", *missing])
        print("Installed.")
    else:
        print(f"Install manually before running the scanner: pip install {' '.join(missing)}")
        sys.exit(1)


def setup_blizzard():
    print("\n--- Blizzard API credentials ---")
    print("1. Go to https://develop.battle.net/access/clients")
    print("2. Log in / create a Blizzard developer account")
    print("3. Create a client (any name), copy the Client ID and Client Secret")

    from utils.api_requests import get_wow_access_token

    while True:
        client_id = _prompt("WoW Client ID")
        client_secret = _prompt("WoW Client Secret")

        if not client_id or not client_secret:
            print("Both values are required.")
            continue

        print("Validating credentials with Blizzard...")
        try:
            token = get_wow_access_token(client_id, client_secret)
            if token:
                print("Blizzard credentials are valid.")
                return client_id, client_secret
        except Exception as ex:
            print(f"Validation failed: {ex}")

        if not _yes("Try entering them again?"):
            print("Continuing with unvalidated credentials.")
            return client_id, client_secret


def setup_telegram():
    print("\n--- Telegram bot setup ---")
    print("1. Open Telegram and message @BotFather")
    print("2. Send /newbot and follow the prompts")
    print("3. Copy the token BotFather gives you")

    from utils.api_requests import send_telegram_message
    import requests

    bot_token = _prompt("Telegram bot token")

    print("\nNow send any message to your new bot in Telegram (e.g. 'hi').")
    input("Press Enter once you've sent it...")

    chat_id = None
    print("Looking up your chat ID...")
    for attempt in range(3):
        try:
            resp = requests.get(
                f"https://api.telegram.org/bot{bot_token}/getUpdates", timeout=10
            )
            resp.raise_for_status()
            results = resp.json().get("result", [])
            if results:
                chat_id = str(results[-1]["message"]["chat"]["id"])
                break
        except Exception as ex:
            print(f"Lookup failed: {ex}")
        if attempt < 2:
            print("No messages found yet, waiting 3s and retrying...")
            time.sleep(3)

    if chat_id:
        print(f"Found chat ID: {chat_id}")
    else:
        print("Couldn't auto-detect your chat ID.")
        chat_id = _prompt("Enter your Telegram chat ID manually")

    print("Sending a test message...")
    if send_telegram_message(
        "AzerothAuctionAssassin setup: Telegram alerts are working!", bot_token, chat_id
    ):
        print("Test message sent, check Telegram!")
    else:
        print("Failed to send test message; double check the token and chat ID.")

    return bot_token, chat_id


def setup_region():
    print("\n--- WoW region ---")
    print(f"Valid options: {', '.join(VALID_REGIONS)}")
    while True:
        region = _prompt("Region", default="NA").upper()
        if region in VALID_REGIONS:
            return region
        print("Not a valid region, try again.")


def setup_first_item():
    print("\n--- First item to snipe ---")
    print("Find item IDs in a wowhead.com item URL, e.g. wowhead.com/item=194641 -> 194641")
    print("(you can add more anytime with manage_desired_items.py)")

    if not _yes("Add an item threshold now?"):
        return

    item_id = _prompt("Item ID")
    price = _prompt("Alert if buyout price is below (gold)")
    if not item_id or not price:
        print("Skipped, no item added.")
        return

    try:
        price = float(price)
    except ValueError:
        print(f"'{price}' isn't a number, skipping.")
        return

    data = _load_json(DESIRED_ITEMS_PATH)
    data[item_id.strip()] = price
    _save_json(DESIRED_ITEMS_PATH, data)
    print(f"Added item {item_id} at threshold {price} gold to {DESIRED_ITEMS_PATH}")


def run_test_scan():
    if not _yes("Run a one-shot test scan now (DEBUG mode)?"):
        print("You're all set. Run `python mega_alerts.py` whenever you're ready to start scanning.")
        print("Add more items anytime with: python manage_desired_items.py add <item_id>:<price>")
        return

    config = _load_json(MEGA_DATA_PATH)
    config["DEBUG"] = True
    _save_json(MEGA_DATA_PATH, config)

    print("\nStarting mega_alerts.py in DEBUG mode (runs once and exits)...\n")
    subprocess.call([sys.executable, "mega_alerts.py"])

    config["DEBUG"] = False
    _save_json(MEGA_DATA_PATH, config)
    print("\nDEBUG mode turned back off.")
    print("Run `python mega_alerts.py` anytime to start continuous scanning.")


def main():
    print("=== AzerothAuctionAssassin Setup ===")
    os.makedirs(DATA_DIR, exist_ok=True)

    check_dependencies()

    client_id, client_secret = setup_blizzard()
    bot_token, chat_id = setup_telegram()
    region = setup_region()

    config = _load_json(MEGA_DATA_PATH)
    config.update(
        {
            "WOW_CLIENT_ID": client_id,
            "WOW_CLIENT_SECRET": client_secret,
            "TELEGRAM_BOT_TOKEN": bot_token,
            "TELEGRAM_CHAT_ID": chat_id,
            "WOW_REGION": region,
        }
    )
    config.setdefault("SHOW_BID_PRICES", False)
    config.setdefault("MEGA_THREADS", 48)
    config.setdefault("WOWHEAD_LINK", False)
    config.setdefault("USE_POST_MIDNIGHT_ILVL", True)
    _save_json(MEGA_DATA_PATH, config)
    print(f"\nSaved config to {MEGA_DATA_PATH}")

    setup_first_item()

    print("\n=== Setup complete! ===")
    run_test_scan()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nSetup cancelled.")
        sys.exit(1)
