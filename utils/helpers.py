import time
import re
import html


def create_oribos_exchange_pet_link(realm_name, pet_id, region):
    fixed_realm_name = realm_name.lower().replace("'", "").replace(" ", "-")
    if region == "NA":
        url_region = "us"
    else:
        url_region = "eu"
    return f"https://undermine.exchange/#{url_region}-{fixed_realm_name}/82800-{pet_id}"


def create_oribos_exchange_item_link(realm_name, item_id, region):
    fixed_realm_name = realm_name.lower().replace("'", "").replace(" ", "-")
    if region == "NA":
        url_region = "us"
    else:
        url_region = "eu"
    return f"https://undermine.exchange/#{url_region}-{fixed_realm_name}/{item_id}"


def create_saddlebag_link(item_id):
    return f"https://saddlebagexchange.com/wow/item-data/{item_id}"


def get_wow_russian_realm_ids():
    retail_realms = [1602, 1604, 1605, 1614, 1615, 1623, 1923, 1925, 1928, 1929, 1922]
    classic_realms = [4452, 4474]
    sod_realms = [5280, 5285, 5829, 5830]
    return retail_realms + classic_realms + sod_realms


def create_embed(title, description, fields):
    """Create a Discord embed with specified title, description, and fields.
    Parameters:
        - title (str): The title of the embed message.
        - description (str): The description content of the embed message.
        - fields (list): A list of dictionaries, each representing a field with name and value.
    Returns:
        - dict: A dictionary representing the Discord embed object.
    Processing Logic:
        - Uses a default blurple color code for the embed.
        - Adds the current local time as a footer in the embed."""
    embed = {
        "title": title,
        "description": description,
        "color": 0x7289DA,  # Blurple color code
        "fields": fields,
        "footer": {
            "text": time.strftime(
                "%m/%d/%Y %I:%M %p", time.localtime()
            )  # Adds current time as footer
        },
    }
    return embed


def split_list(lst, max_size):
    return [lst[i : i + max_size] for i in range(0, len(lst), max_size)]


def format_embed_for_telegram(embed):
    """Convert a Discord-style embed dict (title/description/fields/footer) into
    a Telegram HTML message, preserving the `**bold**` and `` `code` `` markers
    our own alert text already uses."""

    def esc(text):
        return html.escape(str(text), quote=False)

    lines = [f"<b>{esc(embed['title'])}</b>"]
    if embed.get("description"):
        lines.append(esc(embed["description"]))

    for field in embed.get("fields", []):
        lines.append(f"\n<b>{esc(field['name'])}</b>")
        lines.append(esc(field["value"]))

    footer_text = embed.get("footer", {}).get("text")
    if footer_text:
        lines.append(f"\n<i>{esc(footer_text)}</i>")

    text = "\n".join(lines)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    return text
