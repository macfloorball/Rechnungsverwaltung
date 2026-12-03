"""A retired manual number is releasable independently of the automatic next."""
from test_profiles import environment, request, activity
from test_invoice_numbering import add_training
from backend import database as db


def test_release_manual_eleven_when_automatic_next_is_one(environment):
    client, database, _ = environment
    a = activity(client, 1)
    for month in (1, 2):
        add_training(client, 1, a, month)
    period = {'year': 2025, 'month': 1, 'invoice_date': '2026-12-03', 'invoice_number': '2026-11'}
    invoice = request(client, 'POST', '/api/invoices', body=period, expected=201)
    request(client, 'DELETE', f'/api/invoices/{invoice["id"]}', expected=204)
    request(client, 'PUT', '/api/organization/invoice-counter/2026', body={'next_number': 1, 'confirm_reuse': True})
    state = db.get_invoice_counter(2026, database)
    assert state['next_number'] == 1 and not state['release_required']
    assert state['releasable_numbers'] == [11]
    request(client, 'POST', '/api/invoices/preview', body=period, expected=422)
    request(client, 'PUT', '/api/organization/invoice-counter/2026', body={'next_number': 11}, expected=422)
    released = request(client, 'PUT', '/api/organization/invoice-counter/2026', body={'next_number': 11, 'confirm_reuse': True})
    assert released['next_number'] == 1 and released['releasable_numbers'] == []
    assert request(client, 'POST', '/api/invoices/preview', body=period)['invoice_number'] == '2026-11'
    request(client, 'POST', '/api/invoices', body=period, expected=201)
    # Neither a used number nor a never-used number can be freed as a counter jump.
    for number in (11, 10):
        request(client, 'PUT', '/api/organization/invoice-counter/2026', body={'next_number': number, 'confirm_reuse': True}, expected=422)
    other = request(client, 'POST', '/api/profiles', body={'name': 'Other'}, expected=201)['id']
    assert request(client, 'GET', '/api/organization/invoice-counter/2026', other)['releasable_numbers'] == []
    assert request(client, 'GET', '/api/organization/invoice-counter/2027')['releasable_numbers'] == []


def test_release_middle_number_while_tail_is_still_locked(environment):
    client, _, _ = environment
    a = activity(client, 1)
    for month in (1, 2, 3, 4):
        add_training(client, 1, a, month)
    for month, number in ((1, '2026-01'), (2, '2026-02'), (3, '2026-03'), (4, '2026-04')):
        saved = request(client, 'POST', '/api/invoices', body={
            'year': 2025, 'month': month, 'invoice_date': '2026-01-02', 'invoice_number': number}, expected=201)
        if month == 2: middle = saved
    for invoice in (middle, saved):
        request(client, 'DELETE', f'/api/invoices/{invoice["id"]}', expected=204)
    state = request(client, 'PUT', '/api/organization/invoice-counter/2026', body={'next_number': 2, 'confirm_reuse': True})
    # Number 2 is now reusable even though the next automatic number 4 is still locked.
    assert state['retired_numbers'] == [4] and state['release_required'] and state['next_number'] == 4
    assert request(client, 'POST', '/api/invoices/preview', body={
        'year': 2025, 'month': 2, 'invoice_date': '2026-01-02', 'invoice_number': '2026-02'})['invoice_number'] == '2026-02'
