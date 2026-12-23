import { describe, expect, it } from 'vitest';
import { recommendInstrumentalQuery, scoreInstrumentalCandidate } from '../src/index';

describe('recommendInstrumentalQuery', () => {
  it('极简美学 / 设计师 / 质感穿搭 -> 极简 钢琴 纯音乐', () => {
    const result = recommendInstrumentalQuery({
      title: '雾蓝亚麻外套 · 极简慢造工艺',
      body: '设计师品牌秋冬面料质感细节，留白杂志感穿搭记录。',
      tags: ['极简穿搭', '设计师品牌'],
    });
    expect(result).toEqual({
      style: '极简美学',
      query: '极简 钢琴 纯音乐',
      fallbackQueries: ['高级感 纯音乐', '氛围 纯音乐'],
    });
  });

  it('自然治愈 / 旅行 / 风景 -> 治愈 吉他 纯音乐', () => {
    const result = recommendInstrumentalQuery({
      title: '周末海边微风散步',
      body: '逃离城市去看山海，阳光和森林的松弛感。',
      tags: ['旅行', '自然'],
    });
    expect(result).toEqual({
      style: '自然治愈',
      query: '治愈 吉他 纯音乐',
      fallbackQueries: ['自然 轻音乐 纯音乐'],
    });
  });

  it('咖啡 / 美食 / 居家 / 探店 -> 爵士 轻音乐 纯音乐', () => {
    const result = recommendInstrumentalQuery({
      title: '手冲咖啡与居家烘焙下午茶',
      body: '分享一家宝藏咖啡探店，厨房里的慢生活与茶香。',
      tags: ['咖啡', '探店'],
    });
    expect(result).toEqual({
      style: '松弛生活',
      query: '爵士 轻音乐 纯音乐',
      fallbackQueries: ['咖啡厅 纯音乐'],
    });
  });

  it('育儿 / 亲子 / 温暖 -> 温暖 轻音乐 纯音乐', () => {
    const result = recommendInstrumentalQuery({
      title: '宝宝睡前绘本陪伴时光',
      body: '记录亲子成长里的温暖小瞬间。',
      tags: ['育儿', '亲子'],
    });
    expect(result).toEqual({
      style: '温暖治愈',
      query: '温暖 轻音乐 纯音乐',
      fallbackQueries: ['治愈 钢琴 纯音乐'],
    });
  });

  it('科技 / AI / 职场 / 思考 -> 科技 极简 纯音乐', () => {
    const result = recommendInstrumentalQuery({
      title: 'AI 效率工具与开源代码工作流',
      body: '独立产品创业者的职场效率思考与读书笔记。',
      tags: ['AI', '开源'],
    });
    expect(result).toEqual({
      style: '理性科技',
      query: '科技 极简 纯音乐',
      fallbackQueries: ['安静 电子 纯音乐'],
    });
  });

  it('无命中关键词时回退高质感通用纯音乐，且不因英文子串误命中 AI', () => {
    const empty = recommendInstrumentalQuery({ title: '', body: '', tags: [] });
    expect(empty).toEqual({
      style: '高质感通用',
      query: '高级感 轻音乐 纯音乐',
      fallbackQueries: ['钢琴 纯音乐'],
    });

    const english = recommendInstrumentalQuery({
      title: 'Daily notes',
      body: 'Waiting for email replies',
      tags: ['detail'],
    });
    expect(english.style).toBe('高质感通用');
    expect(english.query).toContain('纯音乐');
  });

  it('全部推荐主词与备用词均强制包含「纯音乐」且返回独立副本', () => {
    const cases = [
      { title: '极简建筑', body: '', tags: [] },
      { title: '山海风景', body: '', tags: [] },
      { title: '手冲咖啡', body: '', tags: [] },
      { title: '温暖育儿', body: '', tags: [] },
      { title: '开源代码', body: '', tags: [] },
      { title: '随机内容', body: '', tags: [] },
    ];
    for (const input of cases) {
      const rec = recommendInstrumentalQuery(input);
      expect(rec.query).toContain('纯音乐');
      expect(rec.fallbackQueries.length).toBeGreaterThan(0);
      for (const fallback of rec.fallbackQueries) {
        expect(fallback).toContain('纯音乐');
      }
      rec.fallbackQueries.push('mutated');
      expect(recommendInstrumentalQuery(input).fallbackQueries).not.toContain('mutated');
    }
  });
});

describe('scoreInstrumentalCandidate', () => {
  it('纯音乐 / 钢琴 / 氛围 / 英文器乐词获得高正向得分', () => {
    expect(scoreInstrumentalCandidate('极简钢琴纯音乐 · 慢造氛围')).toBe(5 + 3 + 3 + 2);
    expect(scoreInstrumentalCandidate('Ambient Piano Instrumental Lo-Fi')).toBe(4 + 3 + 3 + 2);
    expect(scoreInstrumentalCandidate('治愈大提琴与小提琴吉他轻音乐伴奏')).toBe(
      3 + 2 + 2 + 2 + 2 + 2,
    );
  });

  it('DJ / 喊麦 / 蹦迪 / 鬼畜 / 搞笑 / Remix / 说唱 / Live 强力扣分', () => {
    expect(scoreInstrumentalCandidate('爆火 DJ 蹦迪神曲 Remix')).toBe(-8 - 10 - 4);
    expect(scoreInstrumentalCandidate('搞笑鬼畜人声')).toBe(-8 - 6);
    expect(scoreInstrumentalCandidate('土嗨喊麦广场舞说唱现场版')).toBe(
      -10 - 10 - 10 - 6 - 3,
    );
    expect(scoreInstrumentalCandidate('Rap Live Remix')).toBe(-6 - 3 - 4);
  });

  it('纯音乐候选得分严格高于 DJ 蹦迪与搞笑鬼畜候选，且不误伤英文正常词', () => {
    const pureScore = scoreInstrumentalCandidate('极简钢琴纯音乐 · 慢造氛围');
    const djScore = scoreInstrumentalCandidate('爆火 DJ 蹦迪神曲 Remix');
    const memeScore = scoreInstrumentalCandidate('搞笑鬼畜人声');
    expect(pureScore).toBeGreaterThan(0);
    expect(djScore).toBeLessThan(0);
    expect(memeScore).toBeLessThan(0);
    expect(pureScore).toBeGreaterThan(djScore);
    expect(pureScore).toBeGreaterThan(memeScore);

    // 不因 olive/therapy 误判 live/rap
    expect(scoreInstrumentalCandidate('Olive Garden Therapy Piano')).toBe(3);
  });
});
