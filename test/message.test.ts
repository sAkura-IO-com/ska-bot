/**
 * 消息段、构建器与解析器测试。
 */

import { describe, expect, it } from "vitest";
import { segment, SegmentBuilder } from "../src/message/segment.js";
import { MessageBuilder, parseFromTemplate } from "../src/message/builder.js";
import { parseMessage, extractPlainText } from "../src/message/parser.js";
import type { Sendable } from "../src/message/elements.js";

describe("segment 工厂", () => {
  it("构造文本段", () => {
    expect(segment.text("hi")).toEqual({ type: "text", data: { text: "hi" } });
  });

  it("构造 @ 段，支持 all", () => {
    expect(segment.at("all")).toEqual({ type: "at", data: { user_id: "all", user_name: undefined } });
    expect(segment.at("u1", "小明")).toEqual({ type: "at", data: { user_id: "u1", user_name: "小明" } });
  });

  it("构造表情段", () => {
    expect(segment.face(4)).toEqual({ type: "face", data: { id: 4, text: undefined } });
  });

  it("Markdown 支持内容与模板两种形式", () => {
    expect(segment.markdown("# t")).toEqual({ type: "markdown", data: { content: "# t" } });
    expect(segment.markdown("TPL", [{ key: "k", values: ["v"] }])).toEqual({
      type: "markdown",
      data: { custom_template_id: "TPL", params: [{ key: "k", values: ["v"] }] },
    });
  });

  it("构造引用段", () => {
    expect(segment.reply("m1")).toEqual({ type: "reply", data: { id: "m1" } });
    expect(segment.reply({ id: "m1", event_id: "e1" })).toEqual({
      type: "reply",
      data: { id: "m1", event_id: "e1" },
    });
  });

  it("构造按钮组", () => {
    const elem = segment.buttons([
      [{ id: "b1", label: "按钮一", type: 2, data: "按钮一" }],
    ]);
    expect(elem.type).toBe("button");
    const rows = (elem.data as { content: { rows: Array<{ buttons: unknown[] }> } }).content.rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].buttons).toHaveLength(1);
  });
});

describe("SegmentBuilder", () => {
  it("链式构建消息段", () => {
    const elems = new SegmentBuilder().reply("m1").at("u1").text(" 你好").build();
    expect(elems).toHaveLength(3);
    expect(elems[0].type).toBe("reply");
    expect(elems[1].type).toBe("at");
    expect(elems[2].type).toBe("text");
  });
});

describe("MessageBuilder", () => {
  const options = { appid: "10001" };

  it("纯文本消息生成 content 与 msg_type=0", async () => {
    const result = await new MessageBuilder(options).build(segment.text("hello"));
    expect(result.messagePayload.content).toBe("hello");
    expect(result.messagePayload.msg_type).toBe(0);
    expect(result.isFile).toBe(false);
  });

  it("携带引用时写入 msg_id", async () => {
    const result = await new MessageBuilder({ ...options, source: { id: "m1" } }).build(
      segment.text("hi"),
    );
    expect(result.messagePayload.msg_id).toBe("m1");
  });

  it("显式引用段同时写入 msg_id 与 message_reference", async () => {
    const result = await new MessageBuilder(options).build([
      segment.reply("m1"),
      segment.text("hi"),
    ]);
    expect(result.messagePayload.msg_id).toBe("m1");
    expect(result.messagePayload.message_reference).toEqual({ message_id: "m1" });
  });

  it("@ 与表情被编码为平台标记", async () => {
    const result = await new MessageBuilder(options).build([
      segment.at("u1"),
      segment.text(" 你好"),
      segment.face(4),
    ]);
    expect(result.messagePayload.content).toBe('<qqbot-at-user id="u1" /> 你好<emoji:4>');
  });

  it("@全体成员", async () => {
    const result = await new MessageBuilder(options).build(segment.at("all"));
    expect(result.messagePayload.content).toBe("<qqbot-at-everyone />");
  });

  it("Markdown 消息 msg_type=2", async () => {
    const result = await new MessageBuilder(options).build(segment.markdown("# 标题"));
    expect(result.messagePayload.msg_type).toBe(2);
    expect(result.messagePayload.markdown).toEqual({ content: "# 标题" });
  });

  it("图片生成待上传的 filePayload", async () => {
    const result = await new MessageBuilder(options).build(segment.image(Buffer.from("abc")));
    expect(result.isFile).toBe(true);
    expect(result.messagePayload.msg_type).toBe(7);
    expect(result.filePayload.file_type).toBe(1);
    expect(Buffer.isBuffer(result.filePayload.file)).toBe(true);
  });

  it("图片 URL 走平台转存", async () => {
    const result = await new MessageBuilder(options).build(segment.image("https://example.com/a.png"));
    expect(result.filePayload.url).toBe("https://example.com/a.png");
  });

  it("视频与语音的 file_type 正确", async () => {
    const video = await new MessageBuilder(options).build(segment.video(Buffer.from("v")));
    const audio = await new MessageBuilder(options).build(segment.audio(Buffer.from("a")));
    expect(video.filePayload.file_type).toBe(2);
    expect(audio.filePayload.file_type).toBe(3);
  });

  it("按钮组装配到 keyboard", async () => {
    const result = await new MessageBuilder(options).build([
      segment.text("选一个"),
      segment.buttons([
        [{ id: "b1", label: "A", type: 2, data: "A" }],
        [{ id: "b2", label: "B", type: 2, data: "B" }],
      ]),
    ]);
    const keyboard = result.messagePayload.keyboard as { bot_appid: string };
    expect(keyboard.bot_appid).toBe("10001");
  });

  it("单行超过 5 个按钮时自动换行", async () => {
    const built = await new MessageBuilder(options).build([
      segment.text("x"),
      ...Array.from({ length: 6 }, (_, i) =>
        segment.button({ id: `b${i}`, render_data: { label: `L${i}` }, action: { type: 2, data: `L${i}` } }),
      ),
    ]);
    const rows = (
      built.messagePayload.keyboard as { content: { rows: Array<{ buttons: unknown[] }> } }
    ).content.rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].buttons).toHaveLength(5);
    expect(rows[1].buttons).toHaveLength(1);
  });

  it("segment.buttons 产出的完整键盘被直接采用", async () => {
    const built = await new MessageBuilder(options).build([
      segment.text("x"),
      segment.buttons([[{ id: "b1", label: "A", type: 2, data: "A" }]]),
    ]);
    const keyboard = built.messagePayload.keyboard as {
      content: { rows: Array<{ buttons: unknown[] }> };
      bot_appid: string;
    };
    expect(keyboard.content.rows).toHaveLength(1);
    expect(keyboard.content.rows[0].buttons).toHaveLength(1);
    expect(keyboard.bot_appid).toBe("10001");
  });

  it("频道场景下 embed 生效", async () => {
    const result = await new MessageBuilder({ ...options, isChannel: true }).build(
      segment.embed("标题", "描述"),
    );
    expect(result.messagePayload.msg_type).toBe(4);
    expect(result.messagePayload.embed).toBeDefined();
  });

  it("非频道场景忽略 embed", async () => {
    const result = await new MessageBuilder(options).build(segment.embed("标题", "描述"));
    expect(result.messagePayload.embed).toBeUndefined();
  });

  it("字符串模板语法可解析", () => {
    const elems = parseFromTemplate("前缀<image,url=https://a.b/c.png>后缀");
    expect(elems.map((e) => e.type)).toEqual(["text", "image", "text"]);
  });

  it("无法识别的标签按文本处理", () => {
    const elems = parseFromTemplate("<unknown,foo=1>");
    expect(elems).toHaveLength(1);
    expect(elems[0].type).toBe("text");
  });
});

describe("parseMessage", () => {
  it("解析 @ 与表情标记", () => {
    const result = parseMessage({
      content: '<@!1234> 你好<emoji:4>',
      mentions: [{ id: "1234", username: "小明" }],
    });
    const types = result.elements.map((e) => e.type);
    expect(types).toContain("at");
    expect(types).toContain("face");
    const at = result.elements.find((e) => e.type === "at") as
      | { data: { user_id: string; user_name?: string } }
      | undefined;
    expect(at?.data.user_id).toBe("1234");
    expect(at?.data.user_name).toBe("小明");
  });

  it("解析 @全体成员", () => {
    const result = parseMessage({ content: "<@everyone> 集合" });
    const at = result.elements.find((e) => e.type === "at") as { data: { user_id: string } };
    expect(at.data.user_id).toBe("all");
  });

  it("剥离对机器人自己的 @（is_you）并吃掉残留空格", () => {
    const result = parseMessage({
      content: "<@HEXOPENID> 我艾特你一下。",
      mentions: [{ id: "HEXOPENID", username: "本地测试bot", is_you: true }],
    });
    expect(result.elements.some((e) => e.type === "at")).toBe(false);
    expect(result.plainText).toBe("我艾特你一下。");
  });

  it("只 @ 机器人不带文字时纯文本为空", () => {
    const result = parseMessage({
      content: "<@HEXOPENID> ",
      mentions: [{ id: "HEXOPENID", username: "本地测试bot", is_you: true }],
    });
    expect(result.plainText).toBe("");
  });

  it("mention 匹配兼容 member_openid / user_openid", () => {
    const result = parseMessage({
      content: "<@HEXOPENID> 你好",
      mentions: [{ member_openid: "HEXOPENID", username: "小明" }],
    });
    const at = result.elements.find((e) => e.type === "at") as
      | { data: { user_id: string; user_name?: string } }
      | undefined;
    expect(at?.data.user_name).toBe("小明");
  });

  it("解析引用消息", () => {
    const result = parseMessage({
      content: "回复内容",
      messageReference: { message_id: "m0" },
    });
    expect(result.elements[0].type).toBe("reply");
    expect((result.elements[0].data as { id: string }).id).toBe("m0");
  });

  it("解析附件为媒体段", () => {
    const result = parseMessage({
      content: "",
      attachments: [
        { content_type: "image/png", url: "https://a.b/c.png", filename: "c.png" },
      ],
    });
    const image = result.elements.find((e) => e.type === "image");
    expect(image).toBeDefined();
  });

  it("附件 URL 缺少协议时补全 https", () => {
    const result = parseMessage({
      content: "",
      attachments: [{ content_type: "image/png", url: "a.b/c.png" }],
    });
    const image = result.elements.find((e) => e.type === "image") as
      | { data: { url: string } }
      | undefined;
    expect(image?.data.url).toBe("https://a.b/c.png");
  });

  it("解析频道链接", () => {
    const result = parseMessage({ content: "去 <#123456> 看看" });
    expect(result.elements.map((e) => e.type)).toContain("link");
  });

  it("提取纯文本", () => {
    const result = parseMessage({
      content: '<@!1234> 你好<emoji:4>',
      mentions: [{ id: "1234", username: "小明" }],
    });
    expect(extractPlainText(result.elements)).toContain("你好");
  });

  it("普通文本原样保留", () => {
    const result = parseMessage({ content: "hello world" });
    expect(extractPlainText(result.elements)).toBe("hello world");
  });
});

describe("Sendable 类型兼容", () => {
  it("支持数组与单段两种写法", async () => {
    const single: Sendable = segment.text("a");
    const many: Sendable = [segment.text("a"), segment.at("u1")];

    const r1 = await new MessageBuilder({ appid: "1" }).build(single);
    const r2 = await new MessageBuilder({ appid: "1" }).build(many);

    expect(r1.messagePayload.content).toBe("a");
    expect(r2.messagePayload.content).toBe('a<qqbot-at-user id="u1" />');
  });
});

describe("markdown 与内联标记的互斥规则", () => {
  it("纯文本 + markdown 权限 → markdown 类型", async () => {
    const result = await new MessageBuilder({ appid: "1", markdownSupport: true }).build(
      segment.text("# 标题"),
    );
    expect(result.messagePayload.msg_type).toBe(2);
    expect(result.messagePayload.markdown).toEqual({ content: "# 标题" });
    expect(result.messagePayload.content).toBe("");
  });

  it("含 @ 时保持文本类型（@ 只在 content 中渲染）", async () => {
    const result = await new MessageBuilder({ appid: "1", markdownSupport: true }).build([
      segment.at("u1"),
      segment.text(" 你好"),
    ]);
    expect(result.messagePayload.msg_type).toBe(0);
    expect(result.messagePayload.markdown).toBeUndefined();
    expect(result.messagePayload.content).toBe('<qqbot-at-user id="u1" /> 你好');
  });

  it("含表情时保持文本类型", async () => {
    const result = await new MessageBuilder({ appid: "1", markdownSupport: true }).build([
      segment.text("hi"),
      segment.face(4),
    ]);
    expect(result.messagePayload.msg_type).toBe(0);
  });

  it("无 markdown 权限时始终为文本类型", async () => {
    const result = await new MessageBuilder({ appid: "1" }).build(segment.text("# 标题"));
    expect(result.messagePayload.msg_type).toBe(0);
    expect(result.messagePayload.content).toBe("# 标题");
  });

  it("显式指定 markdown 段时内容不走 content", async () => {
    const result = await new MessageBuilder({ appid: "1" }).build(segment.markdown("# t"));
    expect(result.messagePayload.msg_type).toBe(2);
    expect(result.messagePayload.markdown).toEqual({ content: "# t" });
  });
});
