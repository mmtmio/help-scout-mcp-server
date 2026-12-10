/**
 * v1.6.0 Stress Tests
 * More challenging scenarios: API errors, boundary conditions, inbox scoping
 */

import { jest } from '@jest/globals';
import nock from 'nock';

process.env.NODE_ENV = 'test';
process.env.HELPSCOUT_APP_ID = 'test-app-id';
process.env.HELPSCOUT_APP_SECRET = 'test-app-secret';

const baseURL = 'https://api.helpscout.net/v2';
const apiRoot = 'https://api.helpscout.net';
const defaultListQuery = { status: 'active,pending,closed', sortField: 'createdAt', sortOrder: 'desc' };

const mockOAuthToken = () => {
  nock(baseURL)
    .post('/oauth2/token')
    .reply(200, {
      access_token: 'test-token',
      token_type: 'bearer',
      expires_in: 7200,
    });
};

describe('v1.6.0 Stress Tests', () => {
  let toolHandler: any;

  beforeEach(async () => {
    nock.cleanAll();
    jest.clearAllMocks();
    mockOAuthToken();

    nock(baseURL)
      .get('/mailboxes')
      .query(true)
      .reply(200, {
        _embedded: { mailboxes: [{ id: 123, name: 'Test' }] },
        page: { size: 1, totalElements: 1, totalPages: 1, number: 1 }
      });

    jest.resetModules();
    // The tool layer no longer loads the axios client; import it so the
    // fresh module registry registers the default behind getClient().
    await import('../utils/helpscout-client.js');
    const toolsModule = await import('../tools/index.js');
    toolHandler = toolsModule.toolHandler;
  });

  afterAll(() => {
    nock.cleanAll();
    nock.restore();
  });

  describe('API Errors', () => {
    it('should handle 401 auth error gracefully', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query(true)
        .reply(401, { error: 'Unauthorized' });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: {}
        }
      });

      expect(scope.isDone()).toBe(true);
      expect(result.isError).toBe(true);
    }, 30000);
  });

  describe('Boundary Conditions', () => {
    it('should stop after the first whole page once limit is reached', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query(defaultListQuery)
        .reply(200, {
          _embedded: { conversations: [
            { id: 1, subject: 'active', createdAt: '2024-01-03T00:00:00Z', status: 'active' },
            { id: 2, subject: 'pending', createdAt: '2024-01-02T00:00:00Z', status: 'pending' },
            { id: 3, subject: 'closed', createdAt: '2024-01-01T00:00:00Z', status: 'closed' }
          ]},
          _links: { next: { href: 'https://api.helpscout.net/v3/conversations?cursor=page-2' } }
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { limit: 1 }
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.returnedCount).toBe(3);
      expect(response.nextCursor).toBe('page-2');
      expect(response.pagination.hasNext).toBe(true);
    });

    it('should handle conversations with null/undefined fields', async () => {
      mockOAuthToken();

      nock(apiRoot)
        .get('/v3/conversations')
        .query(defaultListQuery)
        .reply(200, {
          _embedded: { conversations: [
            { id: 1, subject: null, createdAt: '2024-01-01T00:00:00Z', status: 'active' },
            { id: 2, createdAt: '2024-01-02T00:00:00Z', status: 'active' },  // missing subject
          ]},
          _links: {}
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: {}
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(result.isError).toBeUndefined();
      expect(response.results.map((r: any) => r.id)).toEqual([1, 2]);
    });

    it('should reject a compiled query longer than 500 characters before calling the API', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot).get('/v3/conversations/search').query(true).reply(200, { _embedded: { conversations: [] } });
      const longQuery = '(body:"' + 'a'.repeat(500) + '")';

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { query: longQuery }
        }
      });

      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toContain('Help Scout allows 500');
      expect(scope.isDone()).toBe(false);
    });

    it('should pass special characters in a raw query through unchanged', async () => {
      mockOAuthToken();

      const specialQuery = '(body:"test\'s "quoted" <html> & symbols")';

      const scope = nock(apiRoot)
        .get('/v3/conversations/search')
        .query({
          query: `(${specialQuery}) AND (status:(active OR pending OR closed))`,
          sortField: 'createdAt',
          sortOrder: 'desc'
        })
        .reply(200, { _embedded: { conversations: [] }, _links: {} });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { query: specialQuery }
        }
      });

      expect(scope.isDone()).toBe(true);
      expect(result.isError).toBeUndefined();
    });
  });

  describe('createdBefore', () => {
    it('should send createdBefore as a createdAt range and not filter results client-side', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations/search')
        .query({
          query: '(createdAt:[* TO 2024-01-10T00:00:00Z]) AND (status:(active OR pending OR closed))',
          sortField: 'createdAt',
          sortOrder: 'desc'
        })
        .reply(200, {
          _embedded: { conversations: [
            { id: 1, subject: 'Old', createdAt: '2024-01-01T00:00:00Z', status: 'active' },
            { id: 2, subject: 'New', createdAt: '2024-01-15T00:00:00Z', status: 'active' }
          ]},
          _links: {}
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { createdBefore: '2024-01-10T00:00:00Z' }
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.results.map((r: any) => r.id)).toEqual([1, 2]);
      expect(response.searchInfo.clientSideFiltering).toBeUndefined();
    });
  });

  describe('Inbox Scoping', () => {
    it('should pass inboxId to v3 List Conversations', async () => {
      mockOAuthToken();

      const inboxId = '456';

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query({ ...defaultListQuery, inboxId })
        .reply(200, { _embedded: { conversations: [] }, _links: {} });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { inboxId }
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.searchInfo.inboxScope).toContain(inboxId);
    });

    it('should reject a non-numeric inboxId before calling the API', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot).get('/v3/conversations').query(true).reply(200, { _embedded: { conversations: [] } });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { inboxId: 'support' }
        }
      });

      expect(result.isError).toBe(true);
      expect((result.content[0] as any).text).toContain('Invalid inbox ID');
      expect(scope.isDone()).toBe(false);
    });
  });
});
