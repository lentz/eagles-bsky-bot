import { setTimeout } from 'node:timers/promises';

import type { API, JSON as MastodonJSON } from 'tsl-mastodon-api';

import { config } from './config.ts';

const maxMastodonRetries = 3;
const initialMastodonRetryDelay = 1000;

export interface MastodonVideoMetadata {
  width: number;
  height: number;
  duration: number;
  previewUrl: string;
}

export interface MastodonMediaAttachment {
  url?: string;
  altText?: string;
  video?: MastodonVideoMetadata;
}

export interface MastodonLinkCard {
  url: string;
  title: string;
  description: string;
  image?: string;
}

export interface MastodonPostData {
  postId: string;
  inReplyToId?: string;
  quotedPostId?: string;
  text: string;
  mediaAttachments: MastodonMediaAttachment[];
  linkCard?: MastodonLinkCard;
}

interface MastodonQuote {
  state: string;
  quoted_status?: { id: string } | null;
  quoted_status_id?: string | null;
}

type MastodonStatus = MastodonJSON.Status & {
  quote?: MastodonQuote | null;
};

function getQuotedPostId(status: MastodonStatus): string | undefined {
  const quote = status.quote;
  if (quote?.state !== 'accepted') {
    return undefined;
  }

  return quote.quoted_status?.id ?? quote.quoted_status_id ?? undefined;
}

async function retryMastodonRequest(
  request: () => Promise<API.Result>,
): Promise<API.Result> {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request();
      if (result.status >= 400 || result.error) {
        throw new Error('Mastodon request failed', { cause: result });
      }
      return result;
    } catch (error) {
      if (attempt === maxMastodonRetries) {
        throw error;
      }
    }

    await setTimeout(initialMastodonRetryDelay * 2 ** attempt);
  }
}

const postTextReplacements = (
  account: string,
): { pattern: RegExp; replacement: string }[] => [
  { pattern: /<\/p><p>/g, replacement: '\n\n' },
  { pattern: /<br>/g, replacement: '\n' },
  { pattern: /&amp;/g, replacement: '&' },
  {
    pattern: new RegExp(RegExp.escape(account), 'g'),
    replacement: config.bskyHandle,
  },
  {
    pattern: /(?:&nbsp;|@twitter\.com|@sportsbots\.xyz|<:?[^>]+>)/g,
    replacement: '',
  },
];

/**
 * Fetches and formats recent statuses from the configured Mastodon account.
 *
 * @returns Structured post text and associated media metadata.
 */
export async function getMastodonPosts(
  mastodonApi: API,
  account: string,
): Promise<MastodonPostData[]> {
  const accountLookupResponse = await retryMastodonRequest(() =>
    mastodonApi.get('accounts/lookup', {
      acct: account,
    }),
  );
  if (accountLookupResponse.error || accountLookupResponse.status !== 200) {
    throw new Error(`Failed to look up Mastodon account "${account}"`, {
      cause: accountLookupResponse.error,
    });
  }

  const mastodonAccount = accountLookupResponse.json;
  if (!mastodonAccount?.id) {
    throw new Error(`Mastodon lookup returned no account ID for "${account}"`);
  }

  const mastodonStatusesResponse = await retryMastodonRequest(() =>
    mastodonApi.getStatuses(mastodonAccount.id, {
      limit: config.postLimit,
      ...(config.lastMastodonId ? { since_id: config.lastMastodonId } : {}),
    }),
  );

  const statuses = mastodonStatusesResponse.json as MastodonStatus[];

  const posts: MastodonPostData[] = [];
  for (const status of statuses) {
    if (status.reblog || !status.content.trim()) {
      continue;
    }

    const mediaAttachments = status.media_attachments
      .slice(0, 4)
      .map((attachment): MastodonMediaAttachment => {
        if (
          attachment.type !== 'image' &&
          attachment.type !== 'gifv' &&
          attachment.type !== 'video'
        ) {
          return {};
        }

        if (attachment.type === 'video' || attachment.type === 'gifv') {
          return {
            url: attachment.url ?? undefined,
            video: {
              width: attachment.meta.original.width,
              height: attachment.meta.original.height,
              duration: attachment.meta.original.duration,
              previewUrl: attachment.preview_url,
            },
          };
        }

        return {
          url: attachment.url ?? undefined,
          ...(attachment.description
            ? { altText: attachment.description }
            : {}),
        };
      });

    let postText = status.content;
    const quotedPostId = getQuotedPostId(status);
    if (quotedPostId) {
      postText = postText.replace(
        /(?:<p\b[^>]*>\s*)?re:\s*<a\b[^>]*>[\s\S]*?<\/a>(?:\s*<\/p>)?/gi,
        '',
      );
    }

    const replacements = postTextReplacements(account);
    for (const { pattern, replacement } of replacements) {
      postText = postText.replace(pattern, replacement);
    }

    let linkCard: MastodonLinkCard | undefined;
    if (status.card != null) {
      postText = postText.replace(
        /\S*(\.com|\.ca|\.org|\.net)\S*(…|\.\.\.)/g,
        status.card.url,
      );
      postText = postText
        .replaceAll(status.card.url, '')
        .replace(/[ \t]+(?=\n|$)/g, '')
        .trim();

      linkCard = {
        url: status.card.url,
        title: status.card.title,
        description: status.card.description,
        ...('image' in status.card && status.card.image
          ? { image: status.card.image }
          : {}),
      };
    }

    posts.push({
      postId: status.id,
      ...(status.in_reply_to_id ? { inReplyToId: status.in_reply_to_id } : {}),
      ...(quotedPostId ? { quotedPostId } : {}),
      text: postText,
      mediaAttachments,
      ...(linkCard ? { linkCard } : {}),
    });
  }

  return posts;
}
