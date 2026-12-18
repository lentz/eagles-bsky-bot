import assert from 'node:assert/strict';
import { test } from 'node:test';

import { config } from '../src/lib/config.ts';
import { getMastodonPosts } from '../src/lib/mastodon.ts';

function mockMastodon(statuses) {
  return {
    get: async (path, query) => {
      assert.equal(path, 'accounts/lookup');
      assert.equal(query.acct, config.mastodonHandle);
      return { status: 200, json: { id: 'mock-account-id' } };
    },
    getStatuses: async (accountId, options) => {
      assert.equal(accountId, 'mock-account-id');
      assert.equal(options.limit, 20);
      assert.equal(options.since_id, config.lastMastodonId || undefined);
      return { json: statuses };
    },
  };
}

test('returns normalized Mastodon post data', async () => {
  const [mastodonPost] = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-1',
        content: '<p>Go Eagles &amp; fly!</p>',
        media_attachments: [],
        card: null,
      },
    ]),
    config.mastodonHandle,
  );

  assert.deepEqual(mastodonPost, {
    postId: 'mastodon-1',
    text: 'Go Eagles & fly!',
    mediaAttachments: [],
  });
});

test('reads accepted quote IDs from full and shallow quote objects', async () => {
  const posts = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-full-quote',
        content:
          '<p>Full quote</p><p>re: <a href="https://mastodon.test/@user/123">https://mastodon.test/@user/123</a></p>',
        media_attachments: [],
        quote: {
          state: 'accepted',
          quoted_status: { id: 'quoted-full-status' },
        },
      },
      {
        id: 'mastodon-shallow-quote',
        content: '<p>Shallow quote</p>',
        media_attachments: [],
        quote: {
          state: 'accepted',
          quoted_status_id: 'quoted-shallow-status',
        },
      },
      {
        id: 'mastodon-hidden-quote',
        content: '<p>Hidden quote</p>',
        media_attachments: [],
        quote: {
          state: 'blocked_account',
          quoted_status_id: 'quoted-hidden-status',
        },
      },
    ]),
    config.mastodonHandle,
  );

  assert.equal(posts[0].text, 'Full quote');
  assert.deepEqual(
    posts.map(({ postId, quotedPostId }) => ({ postId, quotedPostId })),
    [
      {
        postId: 'mastodon-full-quote',
        quotedPostId: 'quoted-full-status',
      },
      {
        postId: 'mastodon-shallow-quote',
        quotedPostId: 'quoted-shallow-status',
      },
      { postId: 'mastodon-hidden-quote', quotedPostId: undefined },
    ],
  );
});

test('removes the generated quote link from status 117792624271831677', async () => {
  const [mastodonPost] = await getMastodonPosts(
    mockMastodon([
      {
        id: '117792624271831677',
        account: { acct: 'Jeff_McLane@sportsbots.xyz' },
        content:
          '<p class="quote-inline">RE: <a href="https://sportsbots.xyz/users/Jeff_McLane/statuses/2132960333161750599" rel="nofollow noopener" translate="no" target="_blank"><span class="invisible">https://</span><span class="ellipsis">sportsbots.xyz/users/Jeff_McLa</span><span class="invisible">ne/statuses/2132960333161750599</span></a></p><p>Jonathan Greenard\'s season by the numbers:</p><p>10 games, 12 tackles, 2 sacks, 3 TFLs, 5 QHs, 2 FFs, 12.4% pressure rate.</p><p>Jalyx Hunt\'s:</p><p>12 games, 26 tackles, 0 sacks, 2 TFLs, 8 QHs, 2 PDs, 14.6% pressure rate. <a href="https://twitter.com/hashtag/Eagles" class="mention hashtag" rel="nofollow noopener" target="_blank">#<span>Eagles</span></a></p>',
        media_attachments: [],
        quote: {
          state: 'accepted',
          quoted_status: { id: '117792607734230587' },
        },
      },
    ]),
    config.mastodonHandle,
  );

  assert.equal(mastodonPost.postId, '117792624271831677');
  assert.equal(mastodonPost.quotedPostId, '117792607734230587');
  assert.equal(
    mastodonPost.text,
    "Jonathan Greenard's season by the numbers:\n\n10 games, 12 tackles, 2 sacks, 3 TFLs, 5 QHs, 2 FFs, 12.4% pressure rate.\n\nJalyx Hunt's:\n\n12 games, 26 tackles, 0 sacks, 2 TFLs, 8 QHs, 2 PDs, 14.6% pressure rate. #Eagles",
  );
});

test('retries transient account lookup and status request failures', async () => {
  let lookupAttempts = 0;
  let statusAttempts = 0;
  const mastodonApi = {
    get: async () => {
      lookupAttempts++;
      return lookupAttempts === 1
        ? { status: 503, json: {} }
        : { status: 200, json: { id: 'mock-account-id' } };
    },
    getStatuses: async () => {
      statusAttempts++;
      if (statusAttempts === 1) {
        throw { status: 503 };
      }
      return { json: [] };
    },
  };

  await getMastodonPosts(mastodonApi, config.mastodonHandle);

  assert.equal(lookupAttempts, 2);
  assert.equal(statusAttempts, 2);
});

test('excludes reblogs and statuses with no content', async () => {
  const posts = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-reblog',
        content: '<p>Reblogged content</p>',
        reblog: { id: 'original-post' },
        media_attachments: [],
      },
      {
        id: 'mastodon-empty',
        content: ' \n ',
        media_attachments: [],
      },
      {
        id: 'mastodon-content',
        content: '<p>Original post</p>',
        media_attachments: [],
      },
    ]),
    config.mastodonHandle,
  );

  assert.deepEqual(
    posts.map(({ postId }) => postId),
    ['mastodon-content'],
  );
});

test('applies Mastodon post text and card URL replacements', async () => {
  const [mastodonPost] = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-replacements',
        content: `<p>@${config.mastodonHandle}&amp;&nbsp;@twitter.com@sportsbots.xyz https://old.com/story…</p><p>Second<br>line</p>`,
        media_attachments: [],
        card: {
          type: 'link',
          url: 'https://sports.test/story',
          title: 'Game recap',
          description: 'A short description',
        },
      },
    ]),
    config.mastodonHandle,
  );

  assert.equal(
    mastodonPost.text,
    '@eagles-bot.bsky.social&\n\nSecond\nline',
  );
});

test('removes a link-card URL reconstructed from Mastodon hidden link spans', async () => {
  const cardUrl =
    'https://www.inquirer.com/eagles/jordan-davis-trade-jaguars-first-round-2027-pick-20261109.html?utm_source=t.co&utm_campaign=edit_social_share_twitter_traffic&utm_medium=social&utm_content=&utm_term=&int_promo=';
  const [mastodonPost] = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-hidden-link',
        content:
          '<p><a href="https://twitter.com/hashtag/Eagles">#<span>Eagles</span></a> trade defensive tackle Jordan Davis to Jaguars for haul including 2027 first-round draft pick. <span class="h-card"><a href="https://twitter.com/Jeff_Neiburg">@<span>Jeff_Neiburg@twitter.com</span></a></span>: <a href="https://www.inquirer.com/eagles/jordan-davis-trade-jaguars-first-round-2027-pick-20261109.html?utm_source=t.co&amp;utm_campaign=edit_social_share_twitter_traffic&amp;utm_medium=social&amp;utm_content=&amp;utm_term=&amp;int_promo="><span class="invisible">https://www.</span><span class="ellipsis">inquirer.com/eagles/jordan-dav</span><span class="invisible">is-trade-jaguars-first-round-2027-pick-20261109.html?utm_source=t.co&amp;utm_campaign=edit_social_share_twitter_traffic&amp;utm_medium=social&amp;utm_content=&amp;utm_term=&amp;int_promo=</span></a></p>',
        media_attachments: [],
        card: {
          type: 'link',
          url: cardUrl,
          title: 'Eagles trade Jordan Davis',
          description: 'Jordan Davis was traded.',
        },
      },
    ]),
    config.mastodonHandle,
  );

  assert.equal(
    mastodonPost.text,
    '#Eagles trade defensive tackle Jordan Davis to Jaguars for haul including 2027 first-round draft pick. @Jeff_Neiburg:',
  );
  assert.equal(mastodonPost.text.length <= 300, true);
  assert.equal(mastodonPost.text.includes(cardUrl), false);
  assert.equal(mastodonPost.linkCard?.url, cardUrl);
});

test('returns media, video, and link-card metadata as structured fields', async () => {
  const [mastodonPost] = await getMastodonPosts(
    mockMastodon([
      {
        id: 'mastodon-media',
        content: '<p>Watch this highlight</p>',
        media_attachments: [
          {
            type: 'image',
            url: 'https://media.test/image.png',
            description: 'Players celebrating',
          },
          {
            type: 'video',
            url: 'https://media.test/highlights.mp4',
            preview_url: 'https://media.test/preview.png',
            meta: {
              original: { width: 1280, height: 720, duration: 120 },
            },
          },
        ],
        card: {
          type: 'photo',
          url: 'https://sports.test/story',
          title: 'Game recap',
          description: 'A short description',
          image: 'https://media.test/card.png',
        },
      },
    ]),
    config.mastodonHandle,
  );

  assert.deepEqual(mastodonPost, {
    postId: 'mastodon-media',
    text: 'Watch this highlight',
    mediaAttachments: [
      {
        url: 'https://media.test/image.png',
        altText: 'Players celebrating',
      },
      {
        url: 'https://media.test/highlights.mp4',
        video: {
          width: 1280,
          height: 720,
          duration: 120,
          previewUrl: 'https://media.test/preview.png',
        },
      },
    ],
    linkCard: {
      url: 'https://sports.test/story',
      title: 'Game recap',
      description: 'A short description',
      image: 'https://media.test/card.png',
    },
  });
});
