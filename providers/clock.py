"""How wrong this computer's clock is, from the time in a server's answer. The same as providers/clock.js."""
from email.utils import parsedate_to_datetime
from urllib.error import HTTPError
from urllib.request import Request, build_opener
import time

from providers.metoffice_warnings import NoRedirect

ADDRESS = 'https://noaa-goes19.s3.amazonaws.com/'
TIMEOUT_MS, SMALL_MS = 8000, 5000


def clock_offset(opener=None, clock=lambda: time.time() * 1000):
    """Milliseconds to add to this computer's clock: 0 when it is right to within a few seconds, None when that is unknown."""
    asked = clock()
    try:
        with (opener or build_opener(NoRedirect()).open)(Request(ADDRESS, method='HEAD'), timeout=TIMEOUT_MS / 1000) as answer:
            headers = answer.headers
    except HTTPError as error:
        # A refusal tells the time as well, but a redirect may come from somebody else.
        if 300 <= error.code < 400: return None
        headers = error.headers
    except OSError:
        return None
    taken = clock() - asked
    try: date = parsedate_to_datetime(headers.get('Date') or '').timestamp() * 1000
    except (TypeError, ValueError, IndexError): return None
    # An answer from a cache has an old time, and one that took long, or that the computer slept through, says too little.
    if headers.get('Age') is not None or taken < 0 or taken > TIMEOUT_MS: return None
    # The header has whole seconds, and it was written somewhere between the question and the answer.
    offset = round(date + 500 - (asked + taken / 2))
    return 0 if abs(offset) < SMALL_MS + taken / 2 else offset
