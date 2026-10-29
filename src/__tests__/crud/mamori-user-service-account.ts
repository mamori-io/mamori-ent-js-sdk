import { MamoriService } from '../../api';
import * as https from 'https';
import { User, MFA_PROVIDER, MFA_SCOPES } from '../../user';
import { noThrow, ignoreError } from '../../utils';
import {
    authProviderRows as harnessAuthProviderRows,
    col as harnessCol,
    isApiError,
    rowsOf,
} from '../../__utility__/auth-test-harness';
import '../../__utility__/jest/error_matcher';

const testbatch = process.env.MAMORI_TEST_BATCH || '';
const host = process.env.MAMORI_SERVER || '';
const username = process.env.MAMORI_USERNAME || '';
const password = process.env.MAMORI_PASSWORD || '';

const INSECURE = new https.Agent({ rejectUnauthorized: false });

/** RFC 5737 TEST-NET-1 — valid IPv4 that is not the test runner's source IP. */
const MOCK_ALLOWED_IP = '192.0.2.1';

function col(row: any, name: string): any {
    return harnessCol(row, name);
}

async function authProviderRows(api: MamoriService, userName: string): Promise<any[]> {
    return harnessAuthProviderRows(api, userName);
}

function mfaRowsForProvider(rows: any[], provider: string): any[] {
    return rows.filter(
        (r) => String(col(r, 'provider_name') || '').toLowerCase() === provider.toLowerCase(),
    );
}

function passwordRows(rows: any[]): any[] {
    return rows.filter(
        (r) => String(col(r, 'provider_name') || '').toLowerCase() === 'password',
    );
}

function optionValue(rows: any[], optionName: string): string {
    const wanted = optionName.toLowerCase();
    for (const row of rows) {
        const name = String(col(row, 'option') || col(row, 'name') || '').toLowerCase();
        if (name === wanted) {
            return String(col(row, 'value') ?? '');
        }
    }
    return '';
}

const MFA_SCOPE_LIST = MFA_SCOPES.map(String);

function applyValues(rows: any[]): string[] {
    return rows
        .map((r) => String(col(r, 'mfa_apply') || '').trim())
        .filter((a) => a.length > 0)
        .sort();
}

/**
 * Scoped SET_USER_SCOPED_MFA writes one SYS.USER_AUTHENTICATION_PROVIDERS row per
 * MFA_APPLY (same as other MFA tests). Password identification must still be present.
 */
function assertServiceMfaRows(rows: any[]) {
    const mfa = mfaRowsForProvider(rows, MFA_PROVIDER.SERVICE);
    expect(mfa.length).toBe(2);
    expect(applyValues(mfa)).toEqual([...MFA_SCOPE_LIST].sort());
    for (const r of mfa) {
        const props = col(r, 'provider_user_properties');
        expect(props != null && String(props).trim() !== '').toBe(true);
    }
    expect(passwordRows(rows).length).toBeGreaterThanOrEqual(1);
    return mfa[0];
}

describe('mamori user service account MFA tests', () => {
    let api: MamoriService;
    const granteepw = 'SvcAcctTestPw9x!';

    beforeAll(async () => {
        if (!host || !username || !password) {
            throw new Error(
                'Missing MAMORI_SERVER / MAMORI_USERNAME / MAMORI_PASSWORD. ' +
                    'Source working/local.sh (or set them in the environment) before running tests.',
            );
        }

        api = new MamoriService(host, INSECURE);
        try {
            await api.login(username, password);
        } catch (e: any) {
            const status = e && e.response && e.response.status;
            throw new Error(
                `Admin login failed (${status || e.message}) for user '${username}' at ${host}. ` +
                    'Check credentials from working/local.sh — service account tests never ran.',
            );
        }
    });

    afterAll(async () => {
        await api.logout();
    });

    async function createValidatedUser(suffix: string): Promise<User> {
        const testUser = ('svc_mfa_' + suffix + '_' + testbatch)
            .toLowerCase()
            .replace(/[^a-z0-9_]/g, '_');
        const k = new User(testUser)
            .withEmail(testUser + '@ace.com')
            .withFullName('Service MFA ' + suffix);
        await ignoreError(k.delete(api));
        const createResult = await noThrow(k.create(api, granteepw));
        expect(createResult).toSucceed();
        const activateResult = await noThrow(
            api.select('ALTER USER ' + testUser + ' SET VALIDATED = TRUE'),
        );
        expect(activateResult).toSucceed();
        return k;
    }

    test('assign service MFA with mock ALLOWED_IP', async () => {
        const k = await createValidatedUser('assign');
        try {
            const setResult = await noThrow(k.setAsServiceAccount(api, MOCK_ALLOWED_IP));
            expect(setResult).toSucceed();

            const listed = await noThrow(k.listUserMfaApply(api));
            expect(isApiError(listed)).toBe(false);
            expect(applyValues(rowsOf(listed))).toEqual([...MFA_SCOPE_LIST].sort());

            const rows = await authProviderRows(api, k.username);
            const serviceRow = assertServiceMfaRows(rows);
            const providerName = String(col(serviceRow, 'provider_name'));

            const optionsResult = await noThrow(
                api.call('USER_AUTH_PROVIDER_OPTIONS', k.username, providerName),
            );
            expect(isApiError(optionsResult)).toBe(false);
            expect(optionValue(rowsOf(optionsResult), 'ALLOWED_IP')).toBe(MOCK_ALLOWED_IP);
        } finally {
            await ignoreError(k.delete(api));
        }
    });

    test('invalid ALLOWED_IP is rejected', async () => {
        const k = await createValidatedUser('badip');
        try {
            const setResult = await noThrow(k.setAsServiceAccount(api, 'not-an-ip'));
            expect(isApiError(setResult)).toBe(true);

            const rows = await authProviderRows(api, k.username);
            expect(mfaRowsForProvider(rows, MFA_PROVIDER.SERVICE).length).toBe(0);
            expect(passwordRows(rows).length).toBeGreaterThanOrEqual(1);
        } finally {
            await ignoreError(k.delete(api));
        }
    });

    test('login from test runner fails when ALLOWED_IP is a mock address', async () => {
        const k = await createValidatedUser('nologin');
        const subjectApi = new MamoriService(host, INSECURE);
        try {
            const setResult = await noThrow(k.setAsServiceAccount(api, MOCK_ALLOWED_IP));
            expect(setResult).toSucceed();
            assertServiceMfaRows(await authProviderRows(api, k.username));

            const loginResult = await noThrow(subjectApi.login(k.username, granteepw));
            expect(isApiError(loginResult)).toBe(true);
        } finally {
            await ignoreError(subjectApi.logout());
            await ignoreError(k.delete(api));
        }
    });
});
