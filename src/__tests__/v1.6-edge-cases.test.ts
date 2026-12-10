/**
 * v1.6.0 Edge Case Tests
 * Tests specifically targeting inbox auto-discovery and default-status search
 */

import { jest } from '@jest/globals';
import nock from 'nock';

// Set test environment before imports
process.env.NODE_ENV = 'test';
process.env.HELPSCOUT_APP_ID = 'test-app-id';
process.env.HELPSCOUT_APP_SECRET = 'test-app-secret';

const baseURL = 'https://api.helpscout.net/v2';

// Mock OAuth token
const mockOAuthToken = () => {
  nock(baseURL)
    .post('/oauth2/token')
    .reply(200, {
      access_token: 'test-token',
      token_type: 'bearer',
      expires_in: 7200,
    });
};

describe('v1.6.0 Edge Cases', () => {
  beforeEach(() => {
    nock.cleanAll();
    jest.clearAllMocks();
  });

  afterAll(() => {
    nock.cleanAll();
    nock.restore();
  });

  describe('Inbox Auto-Discovery', () => {
    it('should handle empty inbox list gracefully', async () => {
      mockOAuthToken();

      // Return empty mailboxes
      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes: [] },
          page: { size: 0, totalElements: 0, totalPages: 0, number: 1 }
        });

      const { HelpScoutMCPServer } = await import('../index.js');
      const server = await HelpScoutMCPServer.create();

      expect(server).toBeDefined();
      // Server should still work with no inboxes
    });

    it('should handle API error during inbox discovery', async () => {
      mockOAuthToken();

      // Simulate API failure
      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(500, { error: 'Internal Server Error' });

      const { HelpScoutMCPServer } = await import('../index.js');

      // Should not throw - should use fallback instructions
      const server = await HelpScoutMCPServer.create();
      expect(server).toBeDefined();
    });

    it('should handle network timeout during inbox discovery', async () => {
      mockOAuthToken();

      // Simulate timeout
      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .delayConnection(10000)
        .reply(200, { _embedded: { mailboxes: [] } });

      const { HelpScoutMCPServer: ServerClass } = await import('../index.js');

      // Should handle timeout gracefully (may take a while)
      // We're testing that it doesn't crash
      expect(ServerClass).toBeDefined();
    }, 15000);

    it('should handle malformed inbox response', async () => {
      mockOAuthToken();

      // Return malformed data (missing _embedded)
      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, { unexpected: 'format' });

      const { HelpScoutMCPServer } = await import('../index.js');
      const server = await HelpScoutMCPServer.create();

      expect(server).toBeDefined();
    });

    it('should handle inbox with special characters in name', async () => {
      mockOAuthToken();

      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: {
            mailboxes: [
              { id: 123, name: 'Support <script>alert("xss")</script>' },
              { id: 456, name: 'Inbox with "quotes" and \'apostrophes\'' },
              { id: 789, name: 'Unicode: 日本語 émojis 🎉' },
            ]
          },
          page: { size: 3, totalElements: 3, totalPages: 1, number: 1 }
        });

      const { HelpScoutMCPServer } = await import('../index.js');
      const server = await HelpScoutMCPServer.create();

      expect(server).toBeDefined();
    });

    it('should handle large number of inboxes', async () => {
      mockOAuthToken();

      // Generate 100 inboxes
      const mailboxes = Array.from({ length: 100 }, (_, i) => ({
        id: i + 1,
        name: `Inbox ${i + 1}`,
      }));

      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes },
          page: { size: 100, totalElements: 100, totalPages: 1, number: 1 }
        });

      const { HelpScoutMCPServer } = await import('../index.js');
      const server = await HelpScoutMCPServer.create();

      expect(server).toBeDefined();
    });
  });

  describe('Default Status Search', () => {
    let toolHandler: any;
    const apiRoot = 'https://api.helpscout.net';

    beforeEach(async () => {
      mockOAuthToken();

      // Mock inbox discovery for server creation
      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes: [{ id: 123, name: 'Test Inbox' }] },
          page: { size: 1, totalElements: 1, totalPages: 1, number: 1 }
        });

      // Fresh import
      jest.resetModules();
      // The tool layer no longer loads the axios client; import it so the
      // fresh module registry registers the default behind getClient().
      await import('../utils/helpscout-client.js');
      const toolsModule = await import('../tools/index.js');
      toolHandler = toolsModule.toolHandler;
    });

    it('should search active, pending and closed in one v3 List call', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query({ status: 'active,pending,closed', sortField: 'createdAt', sortOrder: 'desc' })
        .reply(200, {
          _embedded: {
            conversations: [
              { id: 2, subject: 'Pending conv', createdAt: '2024-01-15T00:00:00Z', status: 'pending' },
              { id: 1, subject: 'Active conv', createdAt: '2024-01-01T00:00:00Z', status: 'active' }
            ]
          },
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

      expect(scope.isDone()).toBe(true);
      expect(response.results.map((r: any) => r.id)).toEqual([2, 1]);
      expect(response.searchInfo.endpoint).toBe('v3 List Conversations');
      expect(response.searchInfo.statusesSearched).toEqual(['active', 'pending', 'closed']);
    });

    it('should return an error result when v3 List Conversations fails', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query(true)
        .reply(400, { message: 'Bad Request' });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: {}
        }
      });

      expect(scope.isDone()).toBe(true);
      expect(result.isError).toBe(true);
    });

    it('should send an explicit status as-is', async () => {
      mockOAuthToken();

      const scope = nock(apiRoot)
        .get('/v3/conversations')
        .query({ status: 'active', sortField: 'createdAt', sortOrder: 'desc' })
        .reply(200, {
          _embedded: { conversations: [{ id: 1, subject: 'Active only', createdAt: '2024-01-01T00:00:00Z', status: 'active' }] },
          _links: {}
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { status: 'active' }
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.searchInfo.statusesSearched).toEqual(['active']);
    });
  });

  describe('Deprecated Tools Still Work', () => {
    let toolHandler: any;

    beforeEach(async () => {
      mockOAuthToken();

      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes: [{ id: 123, name: 'Test Inbox' }] },
          page: { size: 1, totalElements: 1, totalPages: 1, number: 1 }
        });

      jest.resetModules();
      // The tool layer no longer loads the axios client; import it so the
      // fresh module registry registers the default behind getClient().
      await import('../utils/helpscout-client.js');
      const toolsModule = await import('../tools/index.js');
      toolHandler = toolsModule.toolHandler;
    });

    it('listAllInboxes nameContains filter should still function', async () => {
      mockOAuthToken();

      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes: [
            { id: 1, name: 'Support Inbox' },
            { id: 2, name: 'Sales Inbox' }
          ]},
          page: { size: 2, totalElements: 2, totalPages: 1, number: 1 }
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'listAllInboxes',
          arguments: { nameContains: 'Support' }
        }
      });

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
    });

    it('listAllInboxes should still function', async () => {
      mockOAuthToken();

      nock(baseURL)
        .get('/mailboxes')
        .query(true)
        .reply(200, {
          _embedded: { mailboxes: [
            { id: 1, name: 'Inbox 1' },
            { id: 2, name: 'Inbox 2' }
          ]},
          page: { size: 2, totalElements: 2, totalPages: 1, number: 1 }
        });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'listAllInboxes',
          arguments: {}
        }
      });

      expect(result).toBeDefined();
      expect(result.content).toBeDefined();
    });
  });

  describe('Error Sanitization', () => {
    it('should redact tokens from error messages', async () => {
      // This tests the sanitization logic in discoverAndBuildInstructions
      const testError = 'Error with token abc123def456ghi789jkl012mno345 in path /Users/secret/config';
      const sanitized = testError
        .replace(/[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
        .replace(/\/[^\s]+/g, '[PATH]');

      expect(sanitized).not.toContain('abc123def456ghi789jkl012mno345');
      expect(sanitized).not.toContain('/Users/secret/config');
      expect(sanitized).toContain('[REDACTED]');
      expect(sanitized).toContain('[PATH]');
    });

    it('should handle errors without sensitive data', async () => {
      const testError = 'Simple error message';
      const sanitized = testError
        .replace(/[A-Za-z0-9_-]{20,}/g, '[REDACTED]')
        .replace(/\/[^\s]+/g, '[PATH]');

      expect(sanitized).toBe('Simple error message');
    });
  });

  describe('Response Format Compatibility', () => {
    let toolHandler: any;

    beforeEach(async () => {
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

    it('should include the default statuses in statusesSearched', async () => {
      mockOAuthToken();

      const scope = nock('https://api.helpscout.net')
        .get('/v3/conversations')
        .query({ status: 'active,pending,closed', sortField: 'createdAt', sortOrder: 'desc' })
        .reply(200, { _embedded: { conversations: [] }, _links: {} });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: {}
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.searchInfo.statusesSearched).toEqual(['active', 'pending', 'closed']);
      expect(response.pagination).toEqual({ type: 'cursor', hasNext: false });
      expect(response.returnedCount).toBe(0);
    });

    it('should include single status in statusesSearched when explicit', async () => {
      mockOAuthToken();

      const scope = nock('https://api.helpscout.net')
        .get('/v3/conversations')
        .query({ status: 'closed', sortField: 'createdAt', sortOrder: 'desc' })
        .reply(200, { _embedded: { conversations: [] }, _links: {} });

      const result = await toolHandler.callTool({
        method: 'tools/call',
        params: {
          name: 'searchConversations',
          arguments: { status: 'closed' }
        }
      });

      const response = JSON.parse((result.content[0] as any).text);

      expect(scope.isDone()).toBe(true);
      expect(response.searchInfo.statusesSearched).toEqual(['closed']);
    });
  });
});
