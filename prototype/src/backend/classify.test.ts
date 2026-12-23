import { classifyErrors, classifyMutation, classifyQuery, classifyRest, classifyTeamRead, type Sent } from './classify';

const PATH = ['team', 'addMembers'];
const mutation = (payload: unknown, extra: Record<string, unknown> = {}): Sent => ({
  httpStatus: 200,
  body: { data: { team: { addMembers: payload } }, ...extra },
});

describe('classifyMutation', () => {
  it('accepts success with no errors', () => {
    expect(classifyMutation(mutation({ success: true, errors: [], failedMembers: [] }), PATH)).toEqual({ ok: true });
  });

  it('treats HTTP 200 with top-level errors as a failure', () => {
    const v = classifyMutation(
      mutation({ success: true, errors: [] }, { errors: [{ message: 'Something broke', extensions: { statusCode: 500 } }] }),
      PATH,
    );
    expect(v.ok).toBe(false);
  });

  it('reads failedMembers even when errors is empty', () => {
    const v = classifyMutation(
      mutation({ success: false, errors: [], failedMembers: [{ accountId: 'a', code: 'PERMISSION_DENIED', message: 'nope' }] }),
      PATH,
    );
    expect(v).toMatchObject({ ok: false, outcome: 'PERMISSION_DENIED' });
    expect(!v.ok && v.reason).toContain('failedMembers');
  });

  it('classifies payload errors', () => {
    const v = classifyMutation(mutation({ success: false, errors: [{ message: 'Forbidden', extensions: { statusCode: 403 } }] }), PATH);
    expect(v).toMatchObject({ ok: false, outcome: 'PERMISSION_DENIED' });
  });

  it('is INCONCLUSIVE when success is false with nothing to say why', () => {
    expect(classifyMutation(mutation({ success: false, errors: [] }), PATH)).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });

  it('is INCONCLUSIVE with no payload', () => {
    expect(classifyMutation({ httpStatus: 200, body: { data: { team: null } } }, PATH)).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });
});

describe('classifyErrors', () => {
  it('SCOPE_BLOCKED keeps requiredScopes and providedScopes', () => {
    const v = classifyErrors([
      {
        message: 'Unauthorized',
        extensions: { requiredScopes: ['write:membership:teams'], providedScopes: ['read:jira-work'] },
      },
    ]);
    expect(v).toEqual({
      ok: false,
      outcome: 'SCOPE_BLOCKED',
      reason: 'Unauthorized',
      requiredScopes: ['write:membership:teams'],
      providedScopes: ['read:jira-work'],
    });
  });

  it('SCOPE_BLOCKED from the message alone', () => {
    expect(classifyErrors([{ message: 'Insufficient scope for this action' }]).outcome).toBe('SCOPE_BLOCKED');
  });

  it('AUTH_BLOCKED for a disallowed auth category', () => {
    expect(classifyErrors([{ message: 'Auth category: THIRD_PARTY_OAUTH is not allowed' }]).outcome).toBe('AUTH_BLOCKED');
  });

  it('BAD_QUERY for validation and @optIn errors', () => {
    expect(classifyErrors([{ message: "Validation error of type FieldUndefined: Field 'foo' in type 'Team' is undefined" }]).outcome).toBe('BAD_QUERY');
    expect(classifyErrors([{ message: 'This field requires @optIn(to: "Team-crud")' }]).outcome).toBe('BAD_QUERY');
  });

  it('PERMISSION_DENIED for 403', () => {
    expect(classifyErrors([{ message: 'Nope', extensions: { statusCode: 403 } }]).outcome).toBe('PERMISSION_DENIED');
  });

  it('INCONCLUSIVE for not found, rate limits and anything unclear', () => {
    expect(classifyErrors([{ message: 'x', extensions: { statusCode: 404 } }]).outcome).toBe('INCONCLUSIVE');
    expect(classifyErrors([{ message: 'Too many requests' }]).outcome).toBe('INCONCLUSIVE');
    expect(classifyErrors([{ message: 'Something odd' }]).outcome).toBe('INCONCLUSIVE');
  });
});

describe('transport failures', () => {
  it('timeout is INCONCLUSIVE', () => {
    expect(classifyMutation({ httpStatus: 0, timedOut: true }, PATH)).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });
  it('HTTP 429 is INCONCLUSIVE', () => {
    expect(classifyMutation({ httpStatus: 429, body: {} }, PATH)).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });
  it('a background call without consent is AUTH_BLOCKED', () => {
    const v = classifyMutation({ httpStatus: 0, thrown: { name: 'NEEDS_AUTHENTICATION_ERR', message: 'Authentication Required', status: 401 } }, PATH);
    expect(v).toMatchObject({ ok: false, outcome: 'AUTH_BLOCKED' });
  });
  it('non-JSON 403 is PERMISSION_DENIED', () => {
    expect(classifyMutation({ httpStatus: 403, body: 'Forbidden' }, PATH)).toMatchObject({ ok: false, outcome: 'PERMISSION_DENIED' });
  });
});

describe('classifyTeamRead', () => {
  const read = (teamV2: unknown, errors?: unknown[]): Sent => ({ httpStatus: 200, body: { data: { team: { teamV2 } }, ...(errors ? { errors } : {}) } });

  it('accepts an empty team', () => {
    expect(classifyTeamRead(read({ id: 't', members: { nodes: [], pageInfo: {} } }), { expectMembers: true })).toEqual({ ok: true });
  });

  it('members: null is a failed read, not an empty team', () => {
    expect(classifyTeamRead(read({ id: 't', members: null }), { expectMembers: true })).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });

  it('members: null with a 403 error is PERMISSION_DENIED', () => {
    const v = classifyTeamRead(read({ id: 't', members: null }, [{ message: 'Forbidden', path: ['team', 'teamV2', 'members'], extensions: { statusCode: 403 } }]), {
      expectMembers: true,
    });
    expect(v).toMatchObject({ ok: false, outcome: 'PERMISSION_DENIED' });
  });
});

describe('classifyQuery and classifyRest', () => {
  it('null data with no error is INCONCLUSIVE', () => {
    expect(classifyQuery({ httpStatus: 200, body: { data: { __type: null } } }, ['__type'])).toMatchObject({ ok: false, outcome: 'INCONCLUSIVE' });
  });
  it('Jira 400 is BAD_QUERY, 403 is PERMISSION_DENIED', () => {
    expect(classifyRest({ httpStatus: 400, body: { errorMessages: ['bad JQL'] } })).toMatchObject({ outcome: 'BAD_QUERY' });
    expect(classifyRest({ httpStatus: 403, body: { errorMessages: ['You do not have permission'] } })).toMatchObject({ outcome: 'PERMISSION_DENIED' });
  });
});
