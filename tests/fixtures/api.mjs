/**
 * Synthetic FimTale API fixtures.
 *
 * Everything here is invented for the tests. There are no real accounts,
 * credentials, novel bodies, comments or user profiles. The shapes follow the
 * documented `/api/v1` envelopes used by the current reader code:
 *
 *   /                     -> EditorRecommendTopicArray, AnnouncementArray,
 *                            NewlyPostTopicArray, NewlyUpdateTopicArray
 *   /t/{id}               -> TopicInfo, Menu, ParentInfo, AuthorInfo, ...
 *   /topics               -> TopicArray (q/page/sortby adapter)
 *   /tag/{encoded name}   -> TopicArray
 *   /updates/{encoded name} -> UpdateArray
 *   /comments/topic/{id}  -> CommentArray, MainComment
 *   /favorites            -> FavoriteArray
 *   /history              -> HistoryTopics
 *   /tags                 -> TagArray
 *   /channels             -> ChannelArray
 *   /channel/{id}         -> ChannelInfo, TopicArray
 *   /u/{name}             -> IsUser, UserInfo
 *
 * Tests may override any path through `installApiMock(page, overrides)`.
 */

export const FIXTURE_CREDENTIALS = Object.freeze({
  apiKey: '0123abcd',
  apiPass: '012345abcdef'
});

const CHAPTER_ONE = {
  ID: 4,
  Title: 'Fixture Chapter One',
  IsChapter: true,
  WordCount: 120,
  DateUpdated: 1700000000
};

const CHAPTER_TWO = {
  ID: 5,
  Title: 'Fixture Chapter Two',
  IsChapter: true,
  WordCount: 130,
  DateUpdated: 1700003600
};

export const homePage = {
  EditorRecommendTopicArray: [
    { ID: 101, Title: 'Fixture Editor Pick A', UserName: 'Fixture Author A', Intro: 'Synthetic editor note A.' },
    { ID: 102, Title: 'Fixture Editor Pick B', UserName: 'Fixture Author B', Intro: 'Synthetic editor note B.' }
  ],
  AnnouncementArray: [
    { ID: 201, Title: 'Fixture Announcement A' },
    { ID: 202, Title: 'Fixture Announcement B' }
  ],
  NewlyPostTopicArray: [
    {
      ID: 301,
      Title: 'Fixture Hot A',
      UserName: 'Fixture Author A',
      Views: 1200,
      Upvotes: 80,
      Followers: 40,
      Comments: 12,
      Downvotes: 2,
      WordCount: 9000
    },
    {
      ID: 302,
      Title: 'Fixture Hot B',
      UserName: 'Fixture Author B',
      Views: 800,
      Upvotes: 30,
      Followers: 20,
      Comments: 6,
      Downvotes: 1,
      WordCount: 6000
    },
    {
      ID: 303,
      Title: 'Fixture Hot C',
      UserName: 'Fixture Author C',
      Views: 300,
      Upvotes: 10,
      Followers: 5,
      Comments: 2,
      Downvotes: 0,
      WordCount: 3000
    }
  ],
  NewlyUpdateTopicArray: [
    {
      ID: 401,
      Title: 'Fixture Latest A',
      UserName: 'Fixture Author A',
      DateUpdated: 1700007200,
      WordCount: 1000
    },
    {
      ID: 402,
      Title: 'Fixture Latest B',
      UserName: 'Fixture Author B',
      DateUpdated: 1700003600,
      WordCount: 2000
    }
  ],
  Page: 1,
  TotalPage: 1
};

export const novelWork4 = {
  TopicInfo: {
    ID: 4,
    Title: 'Fixture Work',
    UserName: 'Fixture Author',
    Intro: 'Synthetic introduction for the fixture work.',
    IsChapter: false,
    DateUpdated: 1700000000,
    WordCount: 1234,
    Views: 5678,
    ChapterCount: 2,
    ReviewStatus: 'Fixture Status',
    Background: 'https://example.com/fixture-cover.png',
    Content:
      '<p id="fixture-body">First fixture paragraph.</p>' +
      '<script>window.__fixtureScriptRan = true;</script>' +
      '<p>Second fixture paragraph.</p>',
    Tags: {
      Type: 'Novel',
      Length: 'Long',
      Source: 'Original',
      Rate: 'All',
      Status: 'Completed',
      OtherTags: ['fixture-tag-a', 'fixture-tag-b']
    }
  },
  Menu: [CHAPTER_ONE, CHAPTER_TWO],
  ParentInfo: { ID: 4 },
  AuthorInfo: {
    UserName: 'Fixture Author',
    UserIntro: 'Synthetic author biography.',
    Topics: 3,
    Followers: 11,
    UserHomepage: 'https://example.com/fixture-author'
  },
  PrequelInfo: null,
  SequelInfo: null,
  RecommendWords: [
    { ID: 102, Title: 'Fixture Editor Pick B', UserName: 'Fixture Author B' }
  ],
  ChannelsInvolved: [
    { ID: 900, Name: 'Fixture Channel', Collections: 2 }
  ]
};

export const chapter5 = {
  TopicInfo: {
    ID: 5,
    Title: 'Fixture Chapter Two',
    UserName: 'Fixture Author',
    IsChapter: true,
    DateUpdated: 1700003600,
    WordCount: 130,
    Views: 42,
    Content: '<p>Second fixture chapter body.</p>',
    Tags: {
      Type: 'Novel',
      Length: 'Long',
      Source: 'Original',
      Rate: 'All',
      Status: 'Completed',
      OtherTags: ['fixture-tag-a', 'fixture-tag-b']
    }
  },
  Menu: [CHAPTER_ONE, CHAPTER_TWO],
  ParentInfo: { ID: 4 },
  AuthorInfo: {
    UserName: 'Fixture Author',
    UserIntro: 'Synthetic author biography.',
    Topics: 3,
    Followers: 11,
    UserHomepage: 'https://example.com/fixture-author'
  }
};

export const topicsEmpty = {
  TopicArray: [],
  Page: 1,
  TotalPage: 1
};

export const topicsSearch = {
  TopicArray: [
    {
      ID: 301,
      Title: 'Fixture Search Result A',
      UserName: 'Fixture Author A',
      Views: 1200,
      Upvotes: 80,
      Followers: 40,
      Comments: 12,
      Downvotes: 2,
      WordCount: 9000
    },
    {
      ID: 302,
      Title: 'Fixture Search Result B',
      UserName: 'Fixture Author B',
      Views: 800,
      Upvotes: 30,
      Followers: 20,
      Comments: 6,
      Downvotes: 1,
      WordCount: 6000
    }
  ],
  Page: 1,
  TotalPage: 2
};

// Tag names travel as encoded path segments. The fixture key is the encoded
// pathname that the Playwright mock observes, not a decoded display name.
export const tagDetail = {
  TopicArray: [
    { ID: 301, Title: 'Fixture Tagged A', UserName: 'Fixture Author A', WordCount: 9000 },
    { ID: 302, Title: 'Fixture Tagged B', UserName: 'Fixture Author B', WordCount: 6000 }
  ],
  Page: 1,
  TotalPage: 2
};

export const updatesFeed = {
  UpdateArray: [
    { ID: 501, Title: 'Fixture Update A', UserName: 'Fixture Author A', DateUpdated: 1700007200 },
    { ID: 502, Title: 'Fixture Update B', UserName: 'Fixture Author B', DateUpdated: 1700003600 }
  ],
  Page: 1,
  TotalPage: 2
};

export const commentsTopic4 = {
  MainComment: null,
  CommentArray: [
    { ID: 601, UserName: 'Fixture Reader A', Content: '<p>Synthetic comment A.</p>', Upvotes: 3 },
    { ID: 602, UserName: 'Fixture Reader B', Content: '<p>Synthetic comment B.</p>', Upvotes: 1 }
  ],
  Page: 1,
  TotalPage: 2
};

export const favoritesPage = {
  FavoriteArray: [
    { ID: 4, Title: 'Fixture Work' },
    { ID: 301, Title: 'Fixture Hot A' }
  ],
  Page: 1,
  TotalPage: 1
};

export const historyPage = {
  HistoryTopics: [
    { ID: 4, Title: 'Fixture Work', LastReadChapter: 5 },
    { ID: 301, Title: 'Fixture Hot A', LastReadChapter: 301 }
  ],
  Page: 1,
  TotalPage: 1
};

export const tagsPage = {
  TagArray: [
    ['fixture-tag-a', 12, true, '#cc9966'],
    ['fixture-tag-b', 7, false, '#99ccff']
  ],
  Page: 1,
  TotalPage: 1
};

export const channelsPage = {
  ChannelArray: [
    { ID: 900, Name: 'Fixture Channel', Collections: 2 },
    { ID: 901, Name: 'Fixture Channel Two', Collections: 1 }
  ],
  Page: 1,
  TotalPage: 1
};

export const channel900 = {
  ChannelInfo: { ID: 900, Name: 'Fixture Channel', Intro: 'Synthetic channel introduction.' },
  Collaborators: [
    { UserName: 'Fixture Curator', Role: 'Curator' }
  ],
  TopicArray: [
    { ID: 301, Title: 'Fixture Hot A', UserName: 'Fixture Author A' }
  ],
  Page: 1,
  TotalPage: 2
};

export const userPage = {
  IsUser: true,
  UserInfo: {
    UserName: 'FixtureUser',
    UserIntro: 'Synthetic public profile.',
    Topics: 3,
    Followers: 11
  }
};

export const userPageWithWorks = {
  IsUser: true,
  UserInfo: {
    UserName: 'FixtureUser',
    UserIntro: 'Synthetic public profile with published works.',
    Topics: 2,
    Followers: 11
  },
  TopicArray: [
    { ID: 4, Title: 'Fixture Work' },
    { ID: 301, Title: 'Fixture Hot A' }
  ],
  Page: 1,
  TotalPage: 1
};

export const userSimilarPage = {
  IsUser: false,
  UserArray: [
    { UserName: 'FixtureUser2', UserIntro: 'Similar synthetic user.' },
    { UserName: 'FixtureUser3' }
  ]
};

// A topic whose opening post is returned separately from the comment array.
// The array is empty but the response says more pages exist, so the reader
// must keep pagination reachable.
export const commentsMainOnly = {
  MainComment: {
    ID: 600,
    UserName: 'Fixture OP',
    Content: '<p>Main topic post.</p>',
    Upvotes: 5
  },
  CommentArray: [],
  Page: 1,
  TotalPage: 2
};

/**
 * Default fixture for each endpoint path (after the `/api/v1` base).
 * A request that is not listed here gets a synthetic 404.
 */
export const apiFixtures = Object.freeze({
  '/': homePage,
  '/t/4': novelWork4,
  '/t/5': chapter5,
  '/topics': topicsSearch,
  '/tag/%E7%A7%91%E5%B9%BB': tagDetail,
  '/updates/%E7%A7%91%E5%B9%BB': updatesFeed,
  '/comments/topic/4': commentsTopic4,
  '/favorites': favoritesPage,
  '/history': historyPage,
  '/tags': tagsPage,
  '/channels': channelsPage,
  '/channel/900': channel900,
  '/u/FixtureUser': userPage
});
