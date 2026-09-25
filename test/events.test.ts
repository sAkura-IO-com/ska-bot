/**
 * 事件注册表与解析测试。
 */

import { describe, expect, it } from "vitest";
import {
  EVENT_REGISTRY,
  parseEvent,
  resolveGatewayEvent,
  EventParserMap,
} from "../src/events/registry.js";
import type {
  ActionEvent,
  GroupMemberEvent,
  MessageAuditEvent,
  MessageEvent,
  ReactionEvent,
} from "../src/events/types.js";

describe("事件注册表", () => {
  it("覆盖全部核心网关事件", () => {
    const required = [
      "C2C_MESSAGE_CREATE",
      "GROUP_AT_MESSAGE_CREATE",
      "GROUP_MESSAGE_CREATE",
      "AT_MESSAGE_CREATE",
      "DIRECT_MESSAGE_CREATE",
      "INTERACTION_CREATE",
      "FRIEND_ADD",
      "FRIEND_DEL",
      "GROUP_ADD_ROBOT",
      "GROUP_DEL_ROBOT",
      "GROUP_MEMBER_ADD",
      "GROUP_MEMBER_REMOVE",
      "GROUP_JOIN_REQUEST",
      "GUILD_CREATE",
      "CHANNEL_CREATE",
      "GUILD_MEMBER_ADD",
      "MESSAGE_REACTION_ADD",
      "MESSAGE_AUDIT_PASS",
      "MESSAGE_AUDIT_REJECT",
    ];
    for (const name of required) {
      expect(resolveGatewayEvent(name), `缺少事件: ${name}`).toBeDefined();
    }
  });

  it("注册表内事件名唯一映射到解析器", () => {
    expect(EVENT_REGISTRY.length).toBeGreaterThan(40);
    expect(EventParserMap.size).toBeGreaterThan(20);
  });
});

describe("消息事件解析", () => {
  it("解析群聊 @ 消息", () => {
    const payload = {
      id: "m1",
      content: "<@!botid> 你好",
      group_openid: "g1",
      author: { member_openid: "u1", username: "小明" },
      timestamp: "1750000000",
      mentions: [{ id: "botid", username: "机器人" }],
    };
    const parsed = parseEvent("GROUP_AT_MESSAGE_CREATE", payload);
    expect(parsed).not.toBeNull();

    const event = parsed!.event as MessageEvent;
    expect(event.message_type).toBe("group");
    expect(event.group_id).toBe("g1");
    expect(event.sender.user_id).toBe("u1");
    expect(event.id).toBe("m1");
    expect(event.message.map((e) => e.type)).toContain("at");
  });

  it("解析单聊消息", () => {
    const parsed = parseEvent("C2C_MESSAGE_CREATE", {
      id: "m2",
      content: "hi",
      author: { user_openid: "u2" },
      timestamp: "1750000001",
    });
    const event = parsed!.event as MessageEvent;
    expect(event.message_type).toBe("private");
    expect(event.sender.user_id).toBe("u2");
    expect(event.plain_text).toBe("hi");
  });

  it("解析频道消息与子频道信息", () => {
    const parsed = parseEvent("AT_MESSAGE_CREATE", {
      id: "m3",
      content: "hello",
      channel_id: "c1",
      guild_id: "gd1",
      author: { id: "u3", username: "用户" },
      timestamp: "1750000002",
    });
    const event = parsed!.event as MessageEvent;
    expect(event.message_type).toBe("guild");
    expect(event.channel_id).toBe("c1");
    expect(event.guild_id).toBe("gd1");
  });

  it("解析引用消息并暴露 source", () => {
    const parsed = parseEvent("GROUP_AT_MESSAGE_CREATE", {
      id: "m4",
      content: "回复",
      group_openid: "g1",
      author: { member_openid: "u1" },
      message_reference: { message_id: "m0" },
    });
    const event = parsed!.event as MessageEvent;
    expect(event.source?.id).toBe("m0");
    expect(event.message[0].type).toBe("reply");
  });

  it("解析附件", () => {
    const parsed = parseEvent("GROUP_AT_MESSAGE_CREATE", {
      id: "m5",
      content: "",
      group_openid: "g1",
      author: { member_openid: "u1" },
      attachments: [{ content_type: "image/png", url: "https://a.b/c.png" }],
    });
    const event = parsed!.event as MessageEvent;
    expect(event.attachments).toHaveLength(1);
  });
});

describe("互动事件解析", () => {
  const payload = {
    id: "i1",
    scene: "group",
    group_openid: "g1",
    group_member_openid: "u1",
    data: { type: 2001, resolved: { button_id: "b1", button_data: "payload" } },
  };

  it("按 scene 路由到细分事件名", () => {
    const parsed = parseEvent("INTERACTION_CREATE", payload);
    expect(parsed!.names).toContain("notice.group.action");
    expect(parsed!.names).toContain("notice.action");
  });

  it("暴露按钮与操作者信息", () => {
    const event = parseEvent("INTERACTION_CREATE", payload)!.event as ActionEvent;
    expect(event.interaction_id).toBe("i1");
    expect(event.button_id).toBe("b1");
    expect(event.button_data).toBe("payload");
    expect(event.operator_id).toBe("u1");
  });

  it("单聊场景路由到好友互动", () => {
    const parsed = parseEvent("INTERACTION_CREATE", {
      id: "i2",
      scene: "c2c",
      user_openid: "u2",
      data: { resolved: { button_id: "b2" } },
    });
    expect(parsed!.names).toContain("notice.friend.action");
  });
});

describe("通知类事件解析", () => {
  it("好友增删", () => {
    const parsed = parseEvent("FRIEND_ADD", { openid: "u9", timestamp: "1750000000" });
    expect(parsed!.names).toContain("notice.friend.increase");
    expect((parsed!.event as { user_openid: string }).user_openid).toBe("u9");
  });

  it("群成员变更", () => {
    const parsed = parseEvent("GROUP_MEMBER_REMOVE", {
      group_openid: "g1",
      member_openid: "u1",
      timestamp: "1750000000",
    });
    const event = parsed!.event as GroupMemberEvent;
    expect(event.message_type).toBe("group_member");
    expect(event.sub_type).toBe("decrease");
    expect(event.user_openid).toBe("u1");
  });

  it("入群申请", () => {
    const parsed = parseEvent("GROUP_JOIN_REQUEST", {
      group_openid: "g1",
      member_openid: "u1",
      username: "申请人",
      join_request_id: "jr1",
    });
    const event = parsed!.event as { join_request_id: string };
    expect(event.join_request_id).toBe("jr1");
  });

  it("表态事件", () => {
    const parsed = parseEvent("MESSAGE_REACTION_ADD", {
      guild_id: "gd1",
      channel_id: "c1",
      user_id: "u1",
      target: { id: "m1" },
      emoji: { id: "4", type: 1 },
    });
    const event = parsed!.event as ReactionEvent;
    expect(event.message_id).toBe("m1");
    expect(event.emoji_id).toBe("4");
  });

  it("审核事件", () => {
    const parsed = parseEvent("MESSAGE_AUDIT_REJECT", {
      message_audit: { audit_id: "a1", message_id: "m1", reason: "违规" },
    });
    const event = parsed!.event as MessageAuditEvent;
    expect(event.sub_type).toBe("reject");
    expect(event.audit_id).toBe("a1");
  });

  it("未知事件返回 null", () => {
    expect(parseEvent("SOME_FUTURE_EVENT", {})).toBeNull();
  });
});
