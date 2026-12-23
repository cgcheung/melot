/**
 * 纯音乐智能风格匹配与候选评分引擎（抖音图文配乐专用）。
 * 所有推荐搜索词均强制携带「纯音乐」约束，并对候选列表项打分以排斥喧闹/人声神曲。
 */

export interface InstrumentalQueryInput {
  title: string;
  body: string;
  tags: readonly string[];
}

export interface InstrumentalRecommendation {
  style: string;
  query: string;
  fallbackQueries: string[];
}

interface StyleRule {
  style: string;
  query: string;
  fallbackQueries: readonly string[];
  patterns: readonly RegExp[];
}

const STYLE_RULES: readonly StyleRule[] = [
  {
    style: '极简美学',
    query: '极简 钢琴 纯音乐',
    fallbackQueries: ['高级感 纯音乐', '氛围 纯音乐'],
    patterns: [
      /极简/,
      /黑白/,
      /灰/,
      /质感/,
      /杂志/,
      /慢造/,
      /工艺/,
      /设计师/,
      /亚麻/,
      /羊毛/,
      /面料/,
      /建筑/,
      /侘寂/,
      /留白/,
      /美学/,
      /品牌/,
      /穿搭/,
      /时尚/,
    ],
  },
  {
    style: '自然治愈',
    query: '治愈 吉他 纯音乐',
    fallbackQueries: ['自然 轻音乐 纯音乐'],
    patterns: [
      /自然/,
      /日晒/,
      /山海/,
      /旅行/,
      /风景/,
      /森林/,
      /海边/,
      /微风/,
      /阳光/,
      /散步/,
      /松弛/,
      /户外/,
    ],
  },
  {
    style: '松弛生活',
    query: '爵士 轻音乐 纯音乐',
    fallbackQueries: ['咖啡厅 纯音乐'],
    patterns: [/咖啡/, /烘焙/, /美食/, /探店/, /下午茶/, /居家/, /生活/, /厨房/, /茶/],
  },
  {
    style: '温暖治愈',
    query: '温暖 轻音乐 纯音乐',
    fallbackQueries: ['治愈 钢琴 纯音乐'],
    patterns: [/育儿/, /宝宝/, /亲子/, /陪伴/, /成长/, /温暖/, /绘本/, /家庭/],
  },
  {
    style: '理性科技',
    query: '科技 极简 纯音乐',
    fallbackQueries: ['安静 电子 纯音乐'],
    patterns: [
      /(?<![a-zA-Z])ai(?![a-zA-Z])|(?<![A-Z])AI(?=[A-Z])/i,
      /科技/,
      /工具/,
      /效率/,
      /代码/,
      /产品/,
      /创业/,
      /职场/,
      /思考/,
      /读书/,
      /开源/,
    ],
  },
];

const FALLBACK_RECOMMENDATION: Readonly<{
  style: string;
  query: string;
  fallbackQueries: readonly string[];
}> = {
  style: '高质感通用',
  query: '高级感 轻音乐 纯音乐',
  fallbackQueries: ['钢琴 纯音乐'],
};

/**
 * 根据标题、正文与话题标签推荐最贴合的纯音乐搜索词（强制带「纯音乐」约束）。
 * 按命中关键词数量择优；命中数相同时按内置风格优先级返回；均未命中时回退高质感通用纯音乐。
 */
export function recommendInstrumentalQuery(
  input: InstrumentalQueryInput,
): InstrumentalRecommendation {
  const haystack = `${input.title} ${input.body} ${input.tags.join(' ')}`;

  let bestRule: StyleRule | null = null;
  let bestHits = 0;

  for (const rule of STYLE_RULES) {
    let hits = 0;
    for (const pattern of rule.patterns) {
      if (pattern.test(haystack)) {
        hits += 1;
      }
    }
    if (hits > bestHits) {
      bestHits = hits;
      bestRule = rule;
    }
  }

  if (!bestRule) {
    return {
      style: FALLBACK_RECOMMENDATION.style,
      query: FALLBACK_RECOMMENDATION.query,
      fallbackQueries: [...FALLBACK_RECOMMENDATION.fallbackQueries],
    };
  }

  return {
    style: bestRule.style,
    query: bestRule.query,
    fallbackQueries: [...bestRule.fallbackQueries],
  };
}

interface ScoreTerm {
  pattern: RegExp;
  weight: number;
}

const SCORE_TERMS: readonly ScoreTerm[] = [
  // 正向纯音乐加分词
  { pattern: /纯音乐/, weight: 5 },
  { pattern: /钢琴/, weight: 3 },
  { pattern: /轻音乐/, weight: 3 },
  { pattern: /氛围/, weight: 3 },
  { pattern: /大提琴/, weight: 2 },
  { pattern: /吉他/, weight: 2 },
  { pattern: /小提琴/, weight: 2 },
  { pattern: /治愈/, weight: 2 },
  { pattern: /极简/, weight: 2 },
  { pattern: /伴奏/, weight: 2 },
  { pattern: /instrumental/i, weight: 4 },
  { pattern: /piano/i, weight: 3 },
  { pattern: /ambient/i, weight: 3 },
  { pattern: /lo-?fi/i, weight: 2 },
  // 负向喧闹/人声神曲减分词
  { pattern: /(?<![a-z])dj(?![a-z])/i, weight: -8 },
  { pattern: /喊麦/, weight: -10 },
  { pattern: /蹦迪/, weight: -10 },
  { pattern: /土嗨/, weight: -10 },
  { pattern: /广场舞/, weight: -10 },
  { pattern: /鬼畜/, weight: -8 },
  { pattern: /搞笑/, weight: -6 },
  { pattern: /remix/i, weight: -4 },
  { pattern: /(?<![a-z])rap(?![a-z])|说唱/i, weight: -6 },
  { pattern: /现场版|(?<![a-z])live(?![a-z])/i, weight: -3 },
];

/**
 * 对音乐搜索结果候选条目文本打分：优先选择纯音乐/器乐/氛围类，强力排斥 DJ/喊麦/蹦迪/鬼畜等。
 */
export function scoreInstrumentalCandidate(text: string): number {
  let score = 0;
  for (const term of SCORE_TERMS) {
    if (term.pattern.test(text)) {
      score += term.weight;
    }
  }
  return score;
}
