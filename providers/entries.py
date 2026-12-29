"""Reading a list whose entries can be odd one by one. core/model.js does the same in JavaScript."""


def read_each(rows, read, failure):
    """Reads every row. A few that cannot be read are left out and counted, so that one odd entry does not hide the
    others. When many fail, the source itself has changed and that is an error."""
    unreadable = 0
    for row in rows:
        try:
            read(row)
        except (failure, KeyError, TypeError, ValueError, AttributeError, OverflowError):
            unreadable += 1
    if unreadable > max(3, len(rows) // 20) or (unreadable and unreadable == len(rows)):
        raise failure()
    return unreadable


def left_out(unreadable, fetched):
    """How a result says that entries were left out; nothing when all were read."""
    if not unreadable:
        return {}
    return dict(components=[dict(id='entries', lastSuccessfulFetch=fetched, unreadable=unreadable, error=dict(code='malformed', status=None))])
