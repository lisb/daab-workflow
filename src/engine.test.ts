import fs from 'fs';
import os from 'os';
import path from 'path';
import yaml from 'js-yaml';
import { Workflows, WorkflowContext } from './engine';
import type { Workflow } from './workflow';
import { Repository } from './repository';
import { logger } from '.';

describe('Workflows.validate', () => {
  const test = (input: string, isValid: boolean) => expect(Workflows.validate(yaml.load(input))).toEqual(isValid);
  const valid = (input: string) => test(input, true);
  const invalid = (input: string) => test(input, false);

  it('invalid', () => {
    invalid(`name: test`)
    invalid(`version: 1`)
    invalid(`steps: []`)
    invalid(`on: push`)

    invalid(`
      version: 1
      name: test
    `)
    invalid(`
      version: 1
      steps: []
    `)
    invalid(`
      name: test
      steps: []
    `)
  });

  it('valid', () => {
    valid(`
      version: 1
      name: test
      steps: []
    `)
    valid(`
      version: 1
      name: test
      steps: []
      on: push
    `)
  });
});

const brain = {} as any;
const direct = { api: { dataStore: { me: { id: { high: 1, low: 1 } } } } } as any;
const robot = { brain, direct } as any;
const user = { id: '1' } as any;

describe('WorkflowContext', () => {
  let workflows: Workflows;
  beforeAll(() => {
    const docs = new Map<string, Workflow>();
    docs.set('test', yaml.load(`
      version: 1
      name: test
      on:
        text: { match: trigger_text }
      steps:
        - id: step1
          action: daab:message:text
          with: { text: 何か入力してください }
        - action: daab:message:text
          with: { text: "ECHO >> {{ step1.response }}" }
    `) as Workflow)
    workflows = new Workflows(docs, new Repository());
  });

  it('handleText from workflow_dispatch', async () => {
    const context = workflows.createWorkflowContext('test')!;
    expect(context.isActive()).toBe(true);
    expect(context.state().stepIndex).toBe(0);

    const selectRes = { robot, message: { user }, json: { response: 0, options: ['test'] }, send: jest.fn() } as any;
    await context.startWokflow(selectRes);
    expect(selectRes.send).toHaveBeenCalledTimes(1);
    expect(selectRes.send).toHaveBeenCalledWith('何か入力してください');

    expect(context.isActive()).toBe(true);
    expect(context.state().stepIndex).toBe(0);

    const textRes = { robot, message: { user, text: 'test' }, send: jest.fn() } as any;
    await context.handleText(textRes);
    expect(textRes.send).toHaveBeenCalledTimes(1);
    expect(textRes.send).toHaveBeenCalledWith('ECHO >> test');

    expect(context.isActive()).toBe(false);
    expect(context.state().stepIndex).toBe(0);
  });

  it('handleText from text events', async () => {
    const triggerRes = { robot, message: { user, text: 'trigger_text' }, send: jest.fn() } as any;
    const context = workflows.createWorkflowContextByEvent('text', triggerRes)!;
    await context.triggerWorkflow('text');
    expect(context.isActive()).toBe(true);
    expect(context.state().stepIndex).toBe(-1);

    await context.handleText(triggerRes);
    expect(triggerRes.send).toHaveBeenCalledTimes(1);
    expect(triggerRes.send).toHaveBeenCalledWith('何か入力してください');

    expect(context.isActive()).toBe(true);
    expect(context.state().stepIndex).toBe(0);

    const textRes = { robot, message: { user, text: 'test' }, send: jest.fn() } as any;
    await context.handleText(textRes);
    expect(textRes.send).toHaveBeenCalledTimes(1);
    expect(textRes.send).toHaveBeenCalledWith('ECHO >> test');

    expect(context.isActive()).toBe(false);
    expect(context.state().stepIndex).toBe(0);
  });
});

describe('daab:workflow:load', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daab-workflow-load-'));
  // daab:workflow:load のパスは、実行時のカレントディレクトリからの相対パス
  const rel = (name: string) => path.relative(process.cwd(), path.join(dir, name));
  const write = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  // 読み込む側のワークフロー：start を送り、load して、end を送る
  const workflowFile = (name: string, load: string) => `
    version: 1
    name: ${name}
    on:
      text: { match: '^${name}' }
    defaults:
      nowait: true
    steps:
      - action: daab:message:text
        with: { text: start }
${load}
      - action: daab:message:text
        with: { text: "end: {{ loaded.response.count }}" }
  `;
  const loadStep = (filePath: string, condition = '') => `
      - id: loaded
        ${condition ? `if: '${condition}'` : ''}
        action: daab:workflow:load
        with: { path: '${filePath}' }
  `;

  let repository: Repository;
  let workflows: Workflows;
  const userA = { id: 'A' } as any;
  const userB = { id: 'B' } as any;

  beforeAll(() => {
    // サブフォルダのファイルは、ワークフローとして読み込まれない
    write('common/steps.yml', `
      version: 1
      name: loaded steps
      on:
        text: { match: '^never' }
      defaults:
        nowait: false   # 使われない（読み込む側の defaults に従う）
      steps:
        - action: daab:message:text
          with: { text: "loaded: {{ on.response }}" }
        - if: '{{is on.response "basic exit"}}'
          action: daab:message:text
          with: { text: exit }
          exitFlow: true
    `);
    write('basic.yml', workflowFile('basic', loadStep(rel('common/steps.yml'), '{{not (is on.response "basic no")}}')));

    // 最後のステップで読み込む
    write('common/last.yml', `
      steps:
        - action: daab:message:text
          with: { text: last 1 }
        - action: daab:message:text
          with: { text: last 2 }
    `);
    write('last.yml', `
      version: 1
      name: last
      on:
        text: { match: '^last' }
      defaults:
        nowait: true
      steps:
        - action: daab:message:text
          with: { text: start }
        - action: daab:workflow:load
          with: { path: '${rel('common/last.yml')}' }
    `);

    // 読み込んだファイルの中で、さらに読み込む
    write('common/outer.yml', `
      steps:
        - action: daab:message:text
          with: { text: outer start }
        - action: daab:workflow:load
          with: { path: '${rel('common/inner.yml')}' }
        - action: daab:message:text
          with: { text: outer end }
    `);
    write('common/inner.yml', `
      steps:
        - action: daab:message:text
          with: { text: inner }
    `);
    write('nested.yml', workflowFile('nested', loadStep(rel('common/outer.yml'))));

    // パスのテンプレート
    write('common/template-a.yml', `
      steps:
        - action: daab:message:text
          with: { text: template a }
    `);
    write('template.yml', workflowFile('template', loadStep(`${rel('common')}/{{ on.response }}.yml`)));

    // 読み込んだステップで、入力を待つ
    write('common/question.yml', `
      steps:
        - id: answer
          action: daab:message:text
          with: { text: question }
          nowait: false
        - action: daab:message:text
          with: { text: "answer: {{ answer.response }}" }
    `);
    write('question.yml', workflowFile('question', loadStep(rel('common/question.yml'))));

    // エラー
    write('common/invalid-yaml.yml', 'steps: [');
    write('common/list-only.yml', `
      - action: daab:message:text
        with: { text: list only }
    `);
    write('common/not-object.yml', `
      steps:
        - daab:message:text
    `);
    // 自分自身を読み込み続ける（読み込むたびに 301 個のステップが増える）
    write('common/loop.yml', yaml.dump({
      steps: [
        { action: 'daab:workflow:load', with: { path: rel('common/loop.yml') } },
        ...Array.from({ length: 300 }, (_, i) => ({ action: 'daab:message:text', with: { text: `loop ${i}` } })),
      ],
    }));
    write('error-missing.yml', workflowFile('error-missing', loadStep(rel('common/none.yml'))));
    write('error-yaml.yml', workflowFile('error-yaml', loadStep(rel('common/invalid-yaml.yml'))));
    write('error-list.yml', workflowFile('error-list', loadStep(rel('common/list-only.yml'))));
    write('error-step.yml', workflowFile('error-step', loadStep(rel('common/not-object.yml'))));
    write('error-path.yml', workflowFile('error-path', loadStep('')));
    write('error-loop.yml', workflowFile('error-loop', loadStep(rel('common/loop.yml'))));

    repository = new Repository();
    workflows = Workflows.init(dir, repository);
  });

  // nowait のステップは非同期に続けて実行されるため、条件を満たすまで待つ
  async function waitFor(condition: () => boolean) {
    for (let i = 0; i < 100 && !condition(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  const sent = (res: any) => res.send.mock.calls.map(([content]: [string]) => content);

  async function start(text: string, u = userA) {
    const res = { robot, message: { user: u, text }, send: jest.fn() } as any;
    const context = workflows.createWorkflowContextByEvent('text', res) as WorkflowContext;
    await context.triggerWorkflow('text');
    await context.handleText(res);
    return { res, context };
  }

  async function run(text: string) {
    const { res, context } = await start(text);
    await waitFor(() => !context.isActive());
    expect(context.isActive()).toBe(false);
    return sent(res);
  }

  // 入力を待つステップまで進める
  async function startQuestion(text: string, u: any) {
    const { res, context } = await start(text, u);
    await waitFor(() => sent(res).includes('question'));
    expect(sent(res)).toEqual(['start', 'question']);
    expect(context.isActive()).toBe(true);
    return context;
  }

  // 保存した状態から戻して（JSON から作り直して）、入力に答える
  async function answer(context: WorkflowContext, text: string, u: any) {
    const restored = (await repository.findWorkflowContext(context.id))!;
    expect(restored).toBeDefined();
    const res = { robot, message: { user: u, text }, send: jest.fn() } as any;
    await restored.handleText(res);
    await waitFor(() => !restored.isActive());
    expect(restored.isActive()).toBe(false);
    return { restored, sent: sent(res) };
  }

  const definitionSteps = (name: string) => workflows.getWorkflowByName(name)!.steps.length;

  it('loaded files in subfolders are not loaded as workflows', () => {
    expect(workflows.getNames()).not.toContain('loaded steps');
  });

  it('runs the loaded steps right after the load step, then continues to the next step', async () => {
    expect(await run('basic yes')).toEqual(['start', 'loaded: basic yes', 'end: 2']);
  });

  it('does not load when "if" is false', async () => {
    expect(await run('basic no')).toEqual(['start', 'end: ']);
  });

  it('exitFlow in the loaded steps ends the workflow', async () => {
    expect(await run('basic exit')).toEqual(['start', 'loaded: basic exit', 'exit']);
  });

  it('runs the loaded steps when the load step is the last step', async () => {
    expect(await run('last')).toEqual(['start', 'last 1', 'last 2']);
  });

  it('loads in a loaded file', async () => {
    expect(await run('nested')).toEqual(['start', 'outer start', 'inner', 'outer end', 'end: 3']);
  });

  it('evaluates templates in the path', async () => {
    expect(await run('template-a')).toEqual(['start', 'template a', 'end: 1']);
  });

  it('does not change the shared definition, and does not duplicate the loaded steps in the next run', async () => {
    expect(definitionSteps('basic')).toBe(3);
    expect(await run('basic yes')).toEqual(['start', 'loaded: basic yes', 'end: 2']);
    expect(await run('basic yes')).toEqual(['start', 'loaded: basic yes', 'end: 2']);
    expect(definitionSteps('basic')).toBe(3);
  });

  it('continues the loaded steps after waiting for input (restored from JSON)', async () => {
    const context = await startQuestion('question', userA);
    const { restored, sent } = await answer(context, 'hello', userA);
    expect(sent).toEqual(['answer: hello', 'end: 2']);
    expect(restored.state().workflow.steps.length).toBe(5);
    expect(definitionSteps('question')).toBe(3);
  });

  it('two runs of the same workflow do not affect each other', async () => {
    const contextA = await startQuestion('question', userA);
    const contextB = await startQuestion('question', userB);
    expect((await answer(contextA, 'from A', userA)).sent).toEqual(['answer: from A', 'end: 2']);
    expect((await answer(contextB, 'from B', userB)).sent).toEqual(['answer: from B', 'end: 2']);
    expect(definitionSteps('question')).toBe(3);
  });

  describe('errors', () => {
    let error: jest.SpyInstance;
    beforeEach(() => {
      error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);
    });
    afterEach(() => {
      error.mockRestore();
    });

    const loggedMessage = () => String(error.mock.calls[0]?.[0]?.message ?? error.mock.calls[0]?.[0]);

    // エラーでワークフローが終わり、ユーザーの「今のワークフロー」も消える
    async function runError(text: string) {
      const { res, context } = await start(text);
      await waitFor(() => !context.isActive());
      expect(context.isActive()).toBe(false);
      expect(sent(res)).toEqual(['start']);
      expect(await repository.findWorkflowContext(context.id)).toBeUndefined();
      expect((await repository.findUserContextByUserId(userA.id))?.getCurrentWorkflowContextId()).toBeUndefined();
      expect(error).toHaveBeenCalledTimes(1);
      return loggedMessage();
    }

    it('the file does not exist', async () => {
      expect(await runError('error-missing')).toMatch(/failed to load .*none\.yml: ENOENT/);
    });

    it('the file is not valid YAML', async () => {
      expect(await runError('error-yaml')).toMatch(/failed to load .*invalid-yaml\.yml/);
    });

    it('the file has no "steps" (a list of steps only)', async () => {
      expect(await runError('error-list')).toMatch(/"steps" must be a list of steps: .*list-only\.yml/);
    });

    it('a step is not an object', async () => {
      expect(await runError('error-step')).toMatch(/steps\[0\] must be an object: .*not-object\.yml/);
    });

    it('"path" is empty', async () => {
      expect(await runError('error-path')).toMatch(/"path" must be a file path/);
    });

    it('too many steps (circular load)', async () => {
      expect(await runError('error-loop')).toMatch(/too many steps \(more than 1000\): .*loop\.yml/);
    });
  });
});
