import {
  GetCompanyReportInputSchema,
  GetOrganizationConversationsInputSchema,
  GetOrganizationMembersInputSchema,
  GetThreadsInputSchema,
  ListAllInboxesInputSchema,
  ListCustomersInputSchema,
  ListOrganizationsInputSchema,
  SearchConversationsInputSchema,
} from '../schema/types.js';

describe('Schema Validation', () => {
  describe('SearchConversationsInputSchema multi-status defaults', () => {
    it('should accept content filters with sensible defaults', () => {
      const parsed = SearchConversationsInputSchema.parse({
        contentTerms: ['urgent', 'billing'],
      });

      expect(parsed.contentTerms).toEqual(['urgent', 'billing']);
      expect(parsed.status).toBeUndefined();
      expect(parsed.limit).toBe(50);
      expect(parsed.sort).toBe('createdAt');
      expect(parsed.order).toBe('desc');
    });

    it('should validate status enum and reject invalid values', () => {
      expect(SearchConversationsInputSchema.parse({ status: 'spam' }).status).toBe('spam');
      expect(() => SearchConversationsInputSchema.parse({ status: 'invalid' })).toThrow();
    });

    it('should reject out-of-range and fractional limits', () => {
      expect(() => SearchConversationsInputSchema.parse({ limit: 0 })).toThrow();
      expect(() => SearchConversationsInputSchema.parse({ limit: 201 })).toThrow();
      expect(() => SearchConversationsInputSchema.parse({ limit: 10.5 })).toThrow();
    });

    it('should accept date overrides', () => {
      const parsed = SearchConversationsInputSchema.parse({
        contentTerms: ['test'],
        createdAfter: '2024-01-01T00:00:00Z',
        createdBefore: '2024-12-31T23:59:59Z',
      });

      expect(parsed.createdAfter).toBe('2024-01-01T00:00:00Z');
      expect(parsed.createdBefore).toBe('2024-12-31T23:59:59Z');
    });
  });

  describe('SearchConversationsInputSchema', () => {
    it('should accept query without status', () => {
      const input = {
        query: '(body:"test")'
      };

      const parsed = SearchConversationsInputSchema.parse(input);
      
      expect(parsed.query).toBe('(body:"test")');
      expect(parsed.status).toBeUndefined();
      expect(parsed.limit).toBe(50);
      expect(parsed.cursor).toBeUndefined();
    });

    it('should validate status enum', () => {
      const validStatuses = ['active', 'pending', 'closed', 'spam'];
      
      validStatuses.forEach(status => {
        const parsed = SearchConversationsInputSchema.parse({
          status
        });
        expect(parsed.status).toBe(status);
      });

      expect(() => {
        SearchConversationsInputSchema.parse({
          status: 'invalid'
        });
      }).toThrow();
    });

    it('should reject fractional limit values', () => {
      expect(() => {
        SearchConversationsInputSchema.parse({
          limit: 25.7
        });
      }).toThrow();
    });
  });

  describe('v2 page-based pagination schemas', () => {
    it('should accept numeric page inputs for v2 paginated tools', () => {
      expect(GetThreadsInputSchema.parse({ conversationId: '123', page: 4 }).page).toBe(4);
    });

    it('should reject fractional page inputs for v2 paginated tools', () => {
      expect(() => GetThreadsInputSchema.parse({ conversationId: '123', page: 1.5 })).toThrow();
    });
  });

  describe('v3 cursor schemas', () => {
    it('should drop page and keep cursor for searchConversations and listCustomers', () => {
      const conversations = SearchConversationsInputSchema.parse({ page: 3, cursor: 'abc' });
      const customers = ListCustomersInputSchema.parse({ page: 2, mailbox: 123, cursor: 'def' });

      expect('page' in conversations).toBe(false);
      expect(conversations.cursor).toBe('abc');
      expect('page' in customers).toBe(false);
      expect('mailbox' in customers).toBe(false);
      expect(customers.cursor).toBe('def');
      expect(() => SearchConversationsInputSchema.parse({ cursor: '   ' })).toThrow('Cursor cannot be empty');
      expect(() => ListCustomersInputSchema.parse({ cursor: '   ' })).toThrow('Cursor cannot be empty');
    });

    it('should accept only the v3 conversation sort fields', () => {
      ['createdAt', 'modifiedAt', 'number', 'waitingSince'].forEach(sort => {
        expect(SearchConversationsInputSchema.parse({ sort }).sort).toBe(sort);
      });
      ['customerEmail', 'customerName', 'mailboxid', 'status', 'subject'].forEach(sort => {
        expect(() => SearchConversationsInputSchema.parse({ sort })).toThrow();
      });
    });

    it('should cap customerIds at 20 and still accept folderId so the handler can reject it', () => {
      const ids = Array.from({ length: 20 }, (_, index) => index + 1);

      expect(SearchConversationsInputSchema.parse({ customerIds: ids }).customerIds).toHaveLength(20);
      expect(() => SearchConversationsInputSchema.parse({ customerIds: [...ids, 21] })).toThrow();
      expect(SearchConversationsInputSchema.parse({ folderId: 7 }).folderId).toBe(7);
    });
  });

  describe('integer-only numeric tool inputs', () => {
    it('should reject fractional paging and limit values', () => {
      const cases = [
        () => GetThreadsInputSchema.parse({ conversationId: '123', limit: 1.5 }),
        () => SearchConversationsInputSchema.parse({ assignedTo: -1, limit: 1.5 }),
        () => ListOrganizationsInputSchema.parse({ page: 1.5 }),
        () => GetOrganizationMembersInputSchema.parse({ organizationId: '123', page: 1.5 }),
        () => GetOrganizationConversationsInputSchema.parse({ organizationId: '123', page: 1.5 }),
        () => ListAllInboxesInputSchema.parse({ limit: 1.5 }),
      ];

      cases.forEach(parse => expect(parse).toThrow());
    });
  });

  describe('report date schemas', () => {
    it('should accept valid date-only and datetime report inputs', () => {
      expect(GetCompanyReportInputSchema.parse({
        start: '2026-01-01',
        end: '2026-01-31T23:59:59Z',
      })).toEqual(expect.objectContaining({
        start: '2026-01-01',
        end: '2026-01-31T23:59:59Z',
      }));

      expect(GetCompanyReportInputSchema.parse({
        start: '2026-02-01T00:00:00.250-06:00',
        end: '2026-02-28T23:59:59+05:30',
      })).toEqual(expect.objectContaining({
        start: '2026-02-01T00:00:00.250-06:00',
        end: '2026-02-28T23:59:59+05:30',
      }));
    });

    it('should reject malformed or impossible report dates', () => {
      const invalidDateCases = [
        '2026-99-99',
        '2026-02-31',
        '2026-01-01T99:00:00Z',
        '2026-01-01T23:99:00Z',
        '2026-01-01T23:59:99Z',
        '2026-01-01T23:59:59+99:00',
        '2026-01-01T23:59:59+05:99',
        '2026-01-01T',
      ];

      for (const invalidDate of invalidDateCases) {
        expect(() => GetCompanyReportInputSchema.parse({
          start: invalidDate,
          end: '2026-01-31',
        })).toThrow('Report dates must be valid ISO 8601 strings');
      }
    });
  });
});
