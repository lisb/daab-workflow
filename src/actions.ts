// Copyright (c) 2021 Sho Kuroda <krdlab@gmail.com>
//
// This software is released under the MIT License.
// https://opensource.org/licenses/MIT

import fs from 'fs';
import yaml from 'js-yaml';
import type { Robot } from 'lisb-hubot';
import type { Direct, Response, SendableContent } from 'hubot-direct';
import type { Talk, User } from 'hubot-direct/types/direct-js';
import { WorkflowContext } from './engine';
import {
  DefaultAction,
  DefaultActionType,
  isDaabMessageSelectArgs,
  isDaabMessageTextArgs,
  DefaultActionWith,
  WorkflowStepDefaultActionWith,
  isDaabMessageYesNoArgs,
  isDaabMessageTaskArgs,
  isDaabMessageFileArgs,
  isDaabMessageFilesArgs,
  Workflow,
  WorkflowStep,
  WorkflowActionName,
  WorkflowActionType,
  WorkflowActionWith,
} from './workflow';

export class ActionResponse {
  constructor(public readonly data: unknown = {}) {}
}

export interface Action {
  execute(): Promise<ActionResponse | undefined>;
}

export class NoopAction implements Action {
  constructor(private readonly name: string, private readonly args: unknown) {}
  async execute(): Promise<any> {
    return this.args;
  }
}

export class MessageAction implements Action {
  robot: Robot<Direct>;

  constructor(
    readonly action: DefaultActionType,
    readonly args: DefaultActionWith,
    readonly to: string | undefined,
    readonly res: Response<any>
  ) {
    this.robot = (this.res as any).robot;
  }

  private getTargetTalk() {
    const talks = this.robot.brain.rooms();
    const isPairTalk = (talk: Talk) => talk.type === 1; // DirectTalkType.Pair;
    const areYouTarget = (user: User) => user.displayName === this.to;

    const talkId = (this.robot.direct as any).parseInt64(this.to ?? '');
    if (talkId) {
      const talk = talks[`_${talkId.high}_${talkId.low}`];
      if (talk) {
        return talk;
      }
    }

    const talk = Object.values(talks)
      .find((t) => isPairTalk(t) ? t.users.some(areYouTarget) : t.name === this.to);
    if (!talk) {
      throw new Error(`destination talk not found: ${this.to}`);
    }

    return talk;
  }

  private getTargetUser(talk: Talk) {
    const found = talk.users.find((u) => u.displayName === this.to);
    if (!found) {
      throw new Error(`destination talk not found: ${this.to}`);
    }
    return found;
  }

  async execute(): Promise<ActionResponse | undefined> {
    const content = this.createContent(this.action, this.args);
    if (this.to) {
      const talk = this.getTargetTalk();
      this.robot.send({ room: talk.id }, content);
    } else {
      this.res.send(content);
    }
    return undefined;
  }

  // ! FIXME: 実装が雑
  private createContent(action: DefaultActionType, args: DefaultActionWith): SendableContent {
    if (isDaabMessageSelectArgs(action, args)) {
      return {
        question: args.question,
        options: args.options,
      };
    }
    if (isDaabMessageTextArgs(action, args)) {
      return args.text; // FIXME: string だとメッセージ最大長で分割送信されるが { text } だと分割されない
    }
    if (isDaabMessageFileArgs(action, args)) {
      return { path: args.path, name: args.name, type: args.type, text: args.text };
    }
    if (isDaabMessageFilesArgs(action, args)) {
      return { path: args.path, name: args.name, type: args.type, text: args.text };
    }
    if (isDaabMessageYesNoArgs(action, args)) {
      return {
        question: args.question,
      };
    }
    if (isDaabMessageYesNoArgs(action, args)) {
      return {
        question: args.question,
      };
    }
    if (isDaabMessageTaskArgs(action, args)) {
      return {
        title: args.title,
        closing_type: 0, // TODO
      };
    }
    throw new Error(`unknown action: ${action}`);
  }
}

type CustomActionFunction = (args: any, res?: Response<any>) => Promise<ActionResponse | undefined>;

export class CustomAction implements Action {
  private readonly f: CustomActionFunction;

  constructor(
    private readonly name: string,
    private readonly args: unknown,
    readonly res: Response<any>
  ) {
    const mod = require(name);
    this.f = mod.default ?? mod;
  }

  async execute(): Promise<ActionResponse | undefined> {
    return this.f(this.args, this.res);
  }
}

// 1回の実行のステップの数の上限
//  daab:workflow:load の読み込みが循環して（a が b を、b が a を読み込む）、止まらなくなるのを防ぐ
const MAX_STEPS = 1000;

export class WorkflowAction implements Action {
  constructor(
    readonly action: WorkflowActionType,
    readonly args: WorkflowActionWith,
    // その実行の定義。WorkflowContext.create で浅く複製したものなので、steps に代入しても共有している定義は変わらない
    readonly workflow: Workflow,
    // 今のステップの位置
    readonly stepIndex: number
  ) {}

  async execute(): Promise<ActionResponse | undefined> {
    switch (this.action) {
      case WorkflowActionName.Load:
        return this.load();
    }
  }

  // daab:workflow:load：ファイルのステップを、今のステップの直後に挿入する
  private load(): ActionResponse {
    const loaded = readSteps(this.args.path);
    const steps = this.workflow.steps;
    const inserted = [...steps.slice(0, this.stepIndex + 1), ...loaded, ...steps.slice(this.stepIndex + 1)];
    if (inserted.length > MAX_STEPS) {
      throw new Error(`daab:workflow:load: too many steps (more than ${MAX_STEPS}): ${this.args.path}`);
    }
    this.workflow.steps = inserted;
    return new ActionResponse({ path: this.args.path, count: loaded.length });
  }
}

// daab:workflow:load で読み込むファイルを読み、ステップの配列を返す
//  パスは、実行時のカレントディレクトリからの相対パス（daab:message:file の path と同じ）
//  steps 以外のキー（version・name・on・defaults）は使わない
function readSteps(filePath: unknown): WorkflowStep[] {
  if (typeof filePath !== 'string' || !filePath) {
    throw new Error('daab:workflow:load: "path" must be a file path');
  }

  let doc: any;
  try {
    doc = yaml.load(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    throw new Error(`daab:workflow:load: failed to load ${filePath}: ${(e as Error).message}`);
  }

  if (typeof doc !== 'object' || doc === null || Array.isArray(doc) || !Array.isArray(doc.steps)) {
    throw new Error(`daab:workflow:load: "steps" must be a list of steps: ${filePath}`);
  }
  doc.steps.forEach((step: unknown, i: number) => {
    if (typeof step !== 'object' || step === null || Array.isArray(step)) {
      throw new Error(`daab:workflow:load: steps[${i}] must be an object: ${filePath}`);
    }
  });
  return doc.steps as WorkflowStep[];
}
