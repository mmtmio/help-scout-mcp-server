import nock from 'nock';
// Load the axios client so it registers itself as the default behind
// getClient(); the handler modules no longer import it themselves.
import '../utils/helpscout-client.js';
import { ResourceHandler } from '../resources/index.js';
import { cache } from '../utils/cache.js';
import { config } from '../utils/config.js';

describe('ResourceHandler', () => {
  let resourceHandler: ResourceHandler;
  const baseURL = 'https://api.helpscout.net/v2';

  beforeEach(() => {
    // Mock environment for tests
    process.env.HELPSCOUT_CLIENT_ID = 'test-client-id';
    process.env.HELPSCOUT_CLIENT_SECRET = 'test-client-secret';
    process.env.HELPSCOUT_BASE_URL = `${baseURL}/`;

    nock.cleanAll();

    // Clear cache to prevent cached responses from affecting tests
    cache.clear();
    
    // Mock OAuth2 authentication endpoint
    nock(baseURL)
      .persist()
      .post('/oauth2/token')
      .reply(200, {
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 3600,
      });
    
    resourceHandler = new ResourceHandler();
  });

  afterEach(async () => {
    nock.cleanAll();
    // Clean up any pending promises or timers
    await new Promise(resolve => setImmediate(resolve));
  });

  describe('listResources', () => {
    it('should return all available resources', async () => {
      const resources = await resourceHandler.listResources();
      
      expect(resources).toHaveLength(4);
      expect(resources.map(r => r.uri)).toEqual([
        'helpscout://inboxes',
        'helpscout://conversations',
        'helpscout://threads',
        'helpscout://clock'
      ]);
    });

    it('should have proper resource metadata', async () => {
      const resources = await resourceHandler.listResources();
      
      resources.forEach(resource => {
        expect(resource).toHaveProperty('uri');
        expect(resource).toHaveProperty('name');
        expect(resource).toHaveProperty('description');
        expect(resource).toHaveProperty('mimeType', 'application/json');
      });
    });
  });

  describe('handleResource', () => {
    describe('helpscout://inboxes', () => {
      it('should fetch inboxes resource', async () => {
        const mockResponse = {
          _embedded: {
            mailboxes: [
              { id: 1, name: 'Support', email: 'support@example.com' }
            ]
          },
          page: { size: 50, totalElements: 1 },
          _links: { next: null }
        };

        nock(baseURL)
          .get('/mailboxes')
          .query({ page: 1, size: 50 })
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource('helpscout://inboxes');

        expect(resource.uri).toBe('helpscout://inboxes');
        expect(resource.mimeType).toBe('application/json');
        
        const data = JSON.parse(resource.text as string);
        expect(data.inboxes).toHaveLength(1);
        expect(data.inboxes[0].name).toBe('Support');
      });

      it('should handle pagination parameters', async () => {
        const requestedUri = 'helpscout://inboxes?page=2&size=10';
        const mockResponse = {
          _embedded: { mailboxes: [] },
          page: { size: 10, totalElements: 0 }
        };

        nock(baseURL)
          .get('/mailboxes')
          .query({ page: 2, size: 10 })
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource(requestedUri);
        expect(resource.uri).toBe(requestedUri);
      });

      it('should reject invalid size parameters above Help Scout limits', async () => {
        await expect(
          resourceHandler.handleResource('helpscout://inboxes?size=51')
        ).rejects.toThrow('size must be a number between 1 and 50');
      });

      it('should reject partially numeric pagination parameters', async () => {
        await expect(
          resourceHandler.handleResource('helpscout://inboxes?page=1abc')
        ).rejects.toThrow('page must be a number between 1 and 10000');

        await expect(
          resourceHandler.handleResource('helpscout://inboxes?size=10junk')
        ).rejects.toThrow('size must be a number between 1 and 50');
      });
    });

    describe('helpscout://conversations', () => {
      const apiRoot = baseURL.replace('/v2', '');

      it('should fetch conversations from v3 List Conversations', async () => {
        const mockResponse = {
          _embedded: {
            conversations: [
              {
                id: 1,
                subject: 'Test Conversation',
                status: 'active',
                customer: { id: 1, firstName: 'John', lastName: 'Doe' }
              }
            ]
          },
          _links: { self: { href: 'https://api.helpscout.net/v3/conversations' } }
        };

        const scope = nock(apiRoot)
          .get('/v3/conversations')
          .query(actual => Object.keys(actual).length === 0)
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource('helpscout://conversations');

        expect(scope.isDone()).toBe(true);
        expect(resource.uri).toBe('helpscout://conversations');
        expect(resource.mimeType).toBe('application/json');

        const data = JSON.parse(resource.text as string);
        expect(data.conversations).toHaveLength(1);
        expect(data.conversations[0].subject).toBe('Test Conversation');
        expect(data.nextCursor).toBeUndefined();
        expect(data.links).toBeDefined();
      });

      it('should map the legacy mailbox parameter to inboxId', async () => {
        const scope = nock(apiRoot)
          .get('/v3/conversations')
          .query({ inboxId: '123', status: 'active' })
          .reply(200, { _embedded: { conversations: [] }, _links: {} });

        const resource = await resourceHandler.handleResource(
          'helpscout://conversations?status=active&mailbox=123'
        );

        expect(scope.isDone()).toBe(true);
        expect(resource.uri).toBe('helpscout://conversations?status=active&mailbox=123');
      });

      it('should pass the cursor through and return nextCursor from the next link', async () => {
        const requestedUri = 'helpscout://conversations?inboxId=123&cursor=page-2';
        const scope = nock(apiRoot)
          .get('/v3/conversations')
          .query({ inboxId: '123', cursor: 'page-2' })
          .reply(200, {
            _embedded: { conversations: [{ id: 2, subject: 'Second page' }] },
            _links: { next: { href: 'https://api.helpscout.net/v3/conversations?inboxId=123&cursor=page-3' } }
          });

        const resource = await resourceHandler.handleResource(requestedUri);

        expect(scope.isDone()).toBe(true);
        expect(resource.uri).toBe(requestedUri);
        const data = JSON.parse(resource.text as string);
        expect(data.conversations[0].subject).toBe('Second page');
        expect(data.nextCursor).toBe('page-3');
      });

      it('should send every filter as a v3 parameter and drop page and size', async () => {
        const scope = nock(apiRoot)
          .get('/v3/conversations')
          .query({
            inboxId: '123',
            status: 'closed',
            tag: 'urgent',
            modifiedSince: '2023-01-01T00:00:00Z'
          })
          .reply(200, { _embedded: { conversations: [] }, _links: {} });

        const resource = await resourceHandler.handleResource(
          'helpscout://conversations?mailbox=123&status=closed&tag=urgent&modifiedSince=2023-01-01T00:00:00Z&page=2&size=25'
        );

        expect(scope.isDone()).toBe(true);
        expect(resource).toBeDefined();
      });
    });

    describe('helpscout://threads', () => {
      it('should fetch threads resource', async () => {
        const mockResponse = {
          _embedded: {
            threads: [
              {
                id: 1,
                type: 'customer',
                body: 'Test message',
                createdAt: '2023-01-01T00:00:00Z'
              }
            ]
          },
          page: { size: 50, totalElements: 1 },
          _links: { next: null }
        };

        nock(baseURL)
          .get('/conversations/123/threads')
          .query({ page: 1, size: 50 })
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource(
          'helpscout://threads?conversationId=123'
        );

        expect(resource.uri).toBe('helpscout://threads?conversationId=123');
        expect(resource.mimeType).toBe('application/json');
        
        const data = JSON.parse(resource.text as string);
        expect(data.conversationId).toBe('123');
        expect(data.threads).toHaveLength(1);
        expect(data.threads[0].body).toBe('Test message');
        expect(data.pagination).toBeDefined();
        expect(data.links).toBeDefined();
      });

      it('should handle pagination parameters for threads', async () => {
        const requestedUri = 'helpscout://threads?conversationId=123&page=2&size=25';
        const mockResponse = {
          _embedded: {
            threads: []
          },
          page: { size: 25, totalElements: 0, number: 2 },
          _links: { prev: { href: '/conversations/123/threads?page=1' } }
        };

        nock(baseURL)
          .get('/conversations/123/threads')
          .query({ page: 2, size: 25 })
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource(requestedUri);
        
        expect(resource.uri).toBe(requestedUri);
        const data = JSON.parse(resource.text as string);
        expect(data.pagination.number).toBe(2);
        expect(data.pagination.size).toBe(25);
      });

      it('should require conversationId parameter', async () => {
        await expect(
          resourceHandler.handleResource('helpscout://threads')
        ).rejects.toThrow('conversationId parameter is required');
      });

      it('should hide thread bodies when message content redaction is enabled', async () => {
        const originalRedactMessageContent = config.security.redactMessageContent;
        config.security.redactMessageContent = true;

        try {
          const mockResponse = {
            _embedded: {
              threads: [
                {
                  id: 1,
                  type: 'customer',
                  body: 'Customer message with account details',
                  createdAt: '2023-01-01T00:00:00Z'
                },
                {
                  id: 2,
                  type: 'message',
                  body: 'Staff reply with details',
                  createdAt: '2023-01-01T01:00:00Z'
                }
              ]
            },
            page: { size: 50, totalElements: 2 },
            _links: {}
          };

          nock(baseURL)
            .get('/conversations/123/threads')
            .query({ page: 1, size: 50 })
            .reply(200, mockResponse);

          const resource = await resourceHandler.handleResource(
            'helpscout://threads?conversationId=123'
          );

          const data = JSON.parse(resource.text as string);
          expect(data.threads).toHaveLength(2);
          expect(data.threads[0].body).toBe('[Content hidden - set REDACT_MESSAGE_CONTENT=false to view]');
          expect(data.threads[1].body).toBe('[Content hidden - set REDACT_MESSAGE_CONTENT=false to view]');
          expect(data.threads[0].id).toBe(1);
          expect(data.threads[0].type).toBe('customer');
        } finally {
          config.security.redactMessageContent = originalRedactMessageContent;
        }
      });

      it('should show thread bodies when message content redaction is disabled', async () => {
        const originalRedactMessageContent = config.security.redactMessageContent;
        config.security.redactMessageContent = false;

        try {
          const mockResponse = {
            _embedded: {
              threads: [
                {
                  id: 1,
                  type: 'customer',
                  body: 'Visible customer message',
                  createdAt: '2023-01-01T00:00:00Z'
                }
              ]
            },
            page: { size: 50, totalElements: 1 },
            _links: {}
          };

          nock(baseURL)
            .get('/conversations/456/threads')
            .query({ page: 1, size: 50 })
            .reply(200, mockResponse);

          const resource = await resourceHandler.handleResource(
            'helpscout://threads?conversationId=456'
          );

          const data = JSON.parse(resource.text as string);
          expect(data.threads[0].body).toBe('Visible customer message');
        } finally {
          config.security.redactMessageContent = originalRedactMessageContent;
        }
      });

      it('should handle empty threads response', async () => {
        const mockResponse = {
          _embedded: { threads: [] },
          page: { size: 50, totalElements: 0 },
          _links: {}
        };

        nock(baseURL)
          .get('/conversations/456/threads')
          .query({ page: 1, size: 50 })
          .reply(200, mockResponse);

        const resource = await resourceHandler.handleResource(
          'helpscout://threads?conversationId=456'
        );
        
        const data = JSON.parse(resource.text as string);
        expect(data.conversationId).toBe('456');
        expect(data.threads).toHaveLength(0);
      });
    });

    describe('helpscout://clock', () => {
      it('should return MCP host time', async () => {
        const resource = await resourceHandler.handleResource('helpscout://clock');

        expect(resource.uri).toBe('helpscout://clock');
        expect(resource.mimeType).toBe('application/json');
        
        const data = JSON.parse(resource.text as string);
        expect(data).toHaveProperty('isoTime');
        expect(data).toHaveProperty('unixTime');
        expect(data).toHaveProperty('source', 'mcp_host_clock');
        expect(data.note).toContain('local MCP host process clock');
        expect(typeof data.isoTime).toBe('string');
        expect(typeof data.unixTime).toBe('number');
      });

      it('should preserve clock request URI while ignoring parameters that do not apply', async () => {
        const requestedUri = 'helpscout://clock?page=abc&size=too-large';
        const resource = await resourceHandler.handleResource(requestedUri);

        expect(resource.uri).toBe(requestedUri);
        const data = JSON.parse(resource.text as string);
        expect(data).toHaveProperty('isoTime');
        expect(data).toHaveProperty('unixTime');
        expect(data).toHaveProperty('source', 'mcp_host_clock');
      });
    });

    describe('error handling', () => {
      it('should handle unsupported protocols', async () => {
        await expect(
          resourceHandler.handleResource('https://example.com/test')
        ).rejects.toThrow('Unsupported protocol: https');
      });

      it('should handle unknown resource paths', async () => {
        await expect(
          resourceHandler.handleResource('helpscout://unknown')
        ).rejects.toThrow('Unknown resource path: unknown');
      });

      it('should handle API errors', async () => {
        nock(baseURL)
          .get('/mailboxes')
          .query({ page: 1, size: 50 })
          .reply(400, { message: 'Bad Request' });

        await expect(
          resourceHandler.handleResource('helpscout://inboxes')
        ).rejects.toBeDefined();
      });
    });
  });
});
