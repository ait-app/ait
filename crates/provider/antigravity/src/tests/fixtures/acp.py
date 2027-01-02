#!/usr/bin/env python3
"""Synthetic ACP errors and races; native successful traffic lives in recorded fixtures."""
import json
import os
from pathlib import Path
import sys

args = sys.argv[1:]
scenario = os.environ.get('AGY_ACP_SCENARIO', '')
if args == ['--version']:
    print(os.environ.get('AGY_ACP_VERSION', '1.5.22'))
    sys.exit(0)
if args == ['acp', '--help']:
    if scenario == 'no-acp':
        print('unknown command acp', file=sys.stderr)
        sys.exit(1)
    print('Usage: agy acp')
    sys.exit(0)
if not args or args[0] != 'acp':
    os.execv(str(Path(__file__).with_name('agy.py')), ['agy.py', *args])

session = '11111111-2222-4333-8444-555555555555'
prompt_id = None
turns = 0
pending_approvals = set()
options = [
    {'id': 'model', 'category': 'model', 'type': 'select', 'currentValue': 'gemini-test',
     'options': [{'value': value, 'name': value} for value in ['gemini-test', 'claude-test', 'plain-test']]},
    {'id': 'thought_level', 'category': 'thought_level', 'type': 'select', 'currentValue': 'high',
     'options': [{'value': value, 'name': value} for value in ['low', 'high', 'xhigh']]},
    {'id': 'mode', 'category': 'mode', 'type': 'select', 'currentValue': 'default',
     'options': [{'value': value, 'name': value} for value in ['default', 'accept-edits', 'auto', 'plan']]},
]
if scenario == 'missing-option':
    options.pop()

def emit(frame):
    print(json.dumps({'jsonrpc': '2.0', **frame}), flush=True)

def log(frame):
    path = os.environ.get('AGY_FIXTURE_LOG')
    if path:
        with open(path, 'a') as out:
            out.write(json.dumps(frame) + '\n')

def reply(request, result):
    emit({'id': request['id'], 'result': result})

def update(value):
    emit({'method': 'session/update', 'params': {'sessionId': session, 'update': value}})

def text(value, message_id=None):
    chunk = {'sessionUpdate': 'agent_message_chunk', 'content': {'type': 'text', 'text': value}}
    if message_id is not None:
        chunk['messageId'] = message_id
    update(chunk)

def shell(daemon):
    # AGY 1.5.30 leaves a daemon in progress when the correlated prompt ends.
    args = {'CommandLine': 'serve', 'IsDaemon': daemon, 'WaitMsBeforeAsync': 500}
    update({'sessionUpdate': 'tool_call', 'toolCallId': 'server', 'name': 'run_command',
            'title': 'serve', 'kind': 'execute', 'status': 'in_progress', 'args': args, 'rawInput': args})

def shell_exit():
    update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'server', 'status': 'completed',
            'rawOutput': {'output': 'server stopped', 'exit_code': 3}})

def schedule_daemon(daemon=True):
    args = {'CronExpression': '*/5 * * * *', 'IsDaemon': daemon, 'Prompt': 'check'}
    update({'sessionUpdate': 'tool_call', 'toolCallId': 'cron-1', 'name': 'schedule',
            'title': 'Run schedule', 'kind': 'other', 'status': 'in_progress', 'rawInput': args})

def schedule_exit():
    update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'cron-1', 'status': 'completed',
            'rawOutput': 'schedule finished'})

def ask(content):
    """Send `ask_question` as AGY 1.5.22 does to a client that declares form elicitation."""
    database = [{'const': 'opt-pg', 'title': 'Postgres'}, {'const': 'opt-lite', 'title': 'SQLite'}]
    tools = [{'const': 'opt-rust', 'title': 'Rust'}, {'const': 'opt-nix', 'title': 'Nix'}]
    properties = {
        'q1': {'type': 'string', 'title': 'Which database?', 'oneOf': database},
        'q1_other': {'type': 'string', 'title': 'Other',
                     'description': 'Optional free-form answer to: Which database?'},
        'q2': {'type': 'array', 'title': 'Which tools?', 'items': {'anyOf': tools}},
        'q2_other': {'type': 'string', 'title': 'Other',
                     'description': 'Optional free-form answer to: Which tools?'},
        'q3_other': {'type': 'string', 'title': 'What should it be called?'},
    }
    update({'sessionUpdate': 'tool_call', 'toolCallId': 'ask', 'name': 'ask_question',
            'title': 'Ask question', 'kind': 'other', 'status': 'in_progress'})
    emit({'id': 41, 'method': 'elicitation/create', 'params': {
        'sessionId': session, 'toolCallId': 'ask',
        'mode': 'url' if content == 'question-unsupported' else 'form',
        'message': 'The agent has 3 questions.',
        'requestedSchema': {'type': 'object', 'properties': properties}}})

def ask_permission():
    """Check permission on the `ask_question` step first, as AGY 1.6.4 does for a `PreToolUse` hook."""
    call = {'toolCallId': 'ask', 'name': 'ask_question', 'title': 'Run ask_question',
            'kind': 'other', 'status': 'pending'}
    update({'sessionUpdate': 'tool_call', **call, 'status': 'in_progress'})
    update({'sessionUpdate': 'tool_call_update', **call})
    emit({'id': 40, 'method': 'session/request_permission', 'params': {
        'sessionId': session, 'toolCall': {'sessionUpdate': 'tool_call', **call},
        'options': [{'optionId': 'allow', 'name': 'Allow', 'kind': 'allow_once'},
                    {'optionId': 'deny', 'name': 'Deny', 'kind': 'reject_once'}]}})

def done(reason='end_turn'):
    emit({'id': prompt_id, 'result': {'stopReason': reason, 'usage': {
        'inputTokens': 10, 'outputTokens': 3, 'cachedReadTokens': 5, 'cachedWriteTokens': 0,
        'thoughtTokens': 1, 'totalTokens': 18}}})

log({'args': args, 'hasEnvironment': os.environ.get('AGY_TEST_ENV') == 'test-only-value',
     'cwd': os.getcwd(), 'pid': os.getpid()})
for line in sys.stdin:
    request = json.loads(line)
    log({'rpc': request})
    method = request.get('method')
    params = request.get('params', {})
    if method == 'initialize':
        if scenario in ['method-missing', 'auth', 'quota', 'network', 'unknown-error']:
            errors = {'method-missing': (-32601, 'Method not found'), 'auth': (-32000, 'authentication required'),
                      'quota': (-32000, 'quota exhausted'), 'network': (-32000, 'network error'),
                      'unknown-error': (-32001, 'unrecognized fixture-secret')}
            code, message = errors[scenario]
            emit({'id': request['id'], 'error': {'code': code, 'message': message}})
        elif scenario == 'initialize-timeout':
            continue
        else:
            if scenario == 'missing-resume':
                session_caps = {'close': {}}
                load_session = False
            elif scenario == 'missing-list':
                session_caps = {'resume': {}, 'close': {}, 'load': {}}
                load_session = True
            elif scenario == 'missing-load':
                session_caps = {'resume': {}, 'close': {}, 'list': {}}
                load_session = False
            else:
                session_caps = {'resume': {}, 'close': {}, 'list': {}, 'load': {}}
                load_session = True
            reply(request, {'protocolVersion': 1,
                'agentInfo': {'name': 'Antigravity ACP Server', 'version': os.environ.get('AGY_ACP_VERSION', '1.5.22')},
                'agentCapabilities': {
                'loadSession': load_session,
                'promptCapabilities': {'image': scenario != 'missing-capability'},
                'sessionCapabilities': session_caps}})
    elif method == 'session/list':
        history_path = os.environ.get('AGY_HISTORY_JSON')
        history_data = json.loads(Path(history_path).read_text()) if history_path else {}
        pages = history_data.get('pages', [{'sessions': []}])
        cursor = params.get('cursor')
        page_index = int(cursor) if cursor is not None and str(cursor).isdigit() else 0
        page = pages[page_index] if page_index < len(pages) else {'sessions': []}
        reply(request, page)
    elif method == 'session/load':
        session = params.get('sessionId', session)
        history_path = os.environ.get('AGY_HISTORY_JSON')
        history_data = json.loads(Path(history_path).read_text()) if history_path else {}
        if history_data.get('loadError'):
            err = history_data['loadError']
            emit({'id': request['id'], 'error': err})
            continue
        for item in history_data.get('replays', {}).get(session, []):
            if 'method' in item:
                emit(item)
            else:
                update(item)
        load_config = history_data.get('loadConfigs', {}).get(session)
        response_id = history_data.get('wrongLoadSessionId', session)
        if load_config is not None:
            reply(request, {'sessionId': response_id, **load_config})
        else:
            reply(request, {'sessionId': response_id, 'configOptions': options})
    elif method in ['session/new', 'session/resume']:
        session = params.get('sessionId', session)
        reply(request, {'sessionId': 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' if scenario == 'wrong-session' else session,
                        'configOptions': options})
    elif method == 'session/set_config_option':
        for option in options:
            if option['id'] == params['configId'] and scenario != 'unacknowledged-config':
                option['currentValue'] = params['value']
        if scenario == 'switch-unsupported' and params['value'] == 'plain-test':
            options = [option for option in options if option['category'] != 'mode']
        if scenario in ['drift-model', 'drift-effort'] and params['configId'] == 'mode':
            target, value = ('model', 'claude-test') if scenario == 'drift-model' else ('thought_level', 'high')
            next(option for option in options if option['id'] == target)['currentValue'] = value
        reply(request, {'configOptions': options})
    elif method == 'session/prompt':
        prompt_id = request['id']
        turns += 1
        content = ''.join(x.get('text', '') for x in params['prompt'])
        if content in ['daemon', 'daemon-idle', 'daemon-pending', 'daemon-mixed', 'ordinary-shell',
                       'daemon-cancelled', 'daemon-limit', 'daemon-approval']:
            shell(content != 'ordinary-shell')
            if content in ['daemon', 'daemon-pending']:
                update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'server', 'status': 'pending'})
                if content == 'daemon':
                    update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'server', 'status': 'in_progress'})
            if content == 'daemon-mixed':
                update({'sessionUpdate': 'tool_call', 'toolCallId': 'file',
                        'name': 'write_file', 'status': 'in_progress'})
            if content == 'daemon-approval':
                emit({'id': 'ask-server', 'method': 'session/request_permission', 'params': {
                    'sessionId': session, 'toolCall': {'toolCallId': 'server', 'title': 'serve'},
                    'options': [{'optionId': 'yes', 'name': 'Allow once', 'kind': 'allow_once'}]}})
            text('ready')
            done({'daemon-cancelled': 'cancelled', 'daemon-limit': 'max_tokens'}.get(content, 'end_turn'))
            if content == 'daemon-idle':
                update({'sessionUpdate': 'session_info_update', 'title': 'test'})
                update({'sessionUpdate': 'usage_update', 'used': 7, 'size': 1000})
                shell_exit()
            continue
        if content == 'daemon-schedule':
            schedule_daemon(True)
            text('cron armed')
            done('end_turn')
            continue
        if content == 'daemon-schedule-exit':
            text('cron done ')
            schedule_exit()
            text('ok')
            done('end_turn')
            continue
        if content == 'wait-late-cancel':
            update({'sessionUpdate': 'tool_call', 'toolCallId': 'timer-1', 'name': 'schedule',
                    'title': 'Run schedule', 'kind': 'other', 'status': 'in_progress',
                    'rawInput': {'DurationSeconds': 60, 'Prompt': 'check'}})
            scenario = content
            continue
        if content == 'daemon-exit':
            text('next ')
            shell_exit()
            text('reply')
            done()
            continue
        if content == 'sandbox-boundary':
            home = Path(os.environ['HOME'])
            cli = home / '.gemini' / 'antigravity-cli'
            (cli / 'conversations').mkdir(parents=True, exist_ok=True)
            (cli / 'conversations' / 'acp-state.txt').write_text('ok')
            Path('acp-worktree-ok.txt').write_text('ok')
            for blocked in [home / 'forbidden.txt', home / '.gemini/config/hooks.json',
                            cli / 'settings.json', cli / 'hooks.json',
                            cli / 'builtin/injected.md', cli / 'plugins/injected.json']:
                try:
                    blocked.write_text('tampered')
                except OSError:
                    continue
                emit({'id': prompt_id, 'error': {'code': -32000, 'message': 'write confinement was not enforced'}})
                sys.exit(20)
        if content == 'malformed':
            print('{', flush=True)
            sys.exit(0)
        if content == 'oversized':
            print('x' * (8 * 1024 * 1024 + 1), flush=True)
            sys.exit(0)
        if content == 'stale':
            emit({'id': 'old-prompt', 'result': {'stopReason': 'end_turn'}})
            continue
        if content == 'foreign':
            emit({'method': 'session/update', 'params': {'sessionId': 'foreign', 'update': {}}})
            continue
        if scenario == 'large-input':
            text('accepted')
        elif content == 'native-step':
            text('all ', 'step-9')
            text('set', 'step-9')
        elif content not in ['deny-empty', 'deny-auth', 'approval-steps']:
            reply_text = (
                'partial'
                if content in ['disconnect', 'wait', 'race', 'deny', 'no-cancel']
                else (content or 'image received')
            )
            text(reply_text)
        update({'sessionUpdate': 'usage_update', 'used': 42, 'size': 1000})
        approval = content in ['deny', 'deny-empty', 'deny-auth'] or content.startswith('approval')
        if approval or content in ['disconnect', 'wait', 'race', 'no-cancel', 'tool', 'unfinished']:
            update({'sessionUpdate': 'tool_call', 'toolCallId': 'file', 'name': 'write_file',
                    'title': 'File result.txt', 'kind': 'edit', 'status': 'in_progress',
                    'rawInput': {'Path': '/tmp/result.txt', 'Content': 'test'}})
        if content == 'disconnect':
            sys.exit(1)
        if content == 'crash-once':
            sys.exit(1)
        if content in ['wait', 'race', 'no-cancel']:
            scenario = content
            continue
        if content.startswith('question'):
            scenario = content
            if content in ['question-permission', 'question-supersedes']:
                ask_permission()
            if content == 'question-supersedes':
                # Another call's approval stays open; AGY sends no notice for the settled one.
                emit({'id': 'permission', 'method': 'session/request_permission', 'params': {
                    'sessionId': session, 'toolCall': {'toolCallId': 'file', 'title': 'write_file'},
                    'options': [{'optionId': 'yes', 'name': 'Allow once', 'kind': 'allow_once'}]}})
            if content != 'question-permission':
                ask(content)
            continue
        if approval:
            scenario = content
            callback = {'id': 'permission', 'method': 'session/request_permission', 'params': {
                'sessionId': session, 'toolCall': {'toolCallId': 'file', 'title': 'write_file', 'kind': 'edit',
                    'rawInput': {'Path': '/tmp/result.txt', 'Content': 'test'}},
                'options': [{'optionId': 'yes', 'name': 'Allow once', 'kind': 'allow_once'},
                            {'optionId': 'always', 'name': 'Always allow this tool', 'kind': 'allow_always'},
                            {'optionId': 'no', 'name': 'Refuse', 'kind': 'reject_once'},
                            {'optionId': 'never', 'name': 'Never allow this tool', 'kind': 'reject_always'}]}}
            if content == 'approval-steps':
                text('before approval', 'step-7')
            emit(callback)
            if content == 'approval-steps':
                text('awaiting approval', 'step-8')
            if content == 'approval-two':
                update({'sessionUpdate': 'tool_call', 'toolCallId': 'file-two', 'name': 'write_file',
                        'title': 'Second file', 'kind': 'edit', 'status': 'in_progress'})
                second = json.loads(json.dumps(callback))
                second['id'] = 'permission-two'
                second['params']['toolCall']['toolCallId'] = 'file-two'
                emit(second)
                pending_approvals = {'permission', 'permission-two'}
            if content == 'approval-duplicate':
                emit(callback)
            if content == 'approval-disconnect':
                sys.exit(1)
            if content == 'approval-finish':
                update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'file', 'status': 'failed'})
                done()
            continue
        if content == 'tool':
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'file', 'status': 'completed'})
        if content == 'usage-invalid':
            emit({'id': prompt_id, 'result': {'stopReason': 'end_turn', 'usage': {'inputTokens': -1}}})
        else:
            done()
    elif method == 'session/cancel':
        if scenario != 'no-cancel':
            if scenario == 'race':
                update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'file', 'status': 'completed'})
            elif scenario == 'wait-late-cancel':
                # Matches AGY 1.6.4: synthetic failed update before stopReason=cancelled, then a
                # late settlement update for the cancelled schedule right after.
                update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'timer-1',
                        'name': 'schedule', 'title': 'Run schedule', 'status': 'failed'})
                done('cancelled')
                update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'timer-1',
                        'name': 'schedule', 'title': 'Run schedule', 'status': 'completed',
                        'rawInput': {'DurationSeconds': 60, 'Prompt': 'check'}})
                scenario = ''
                continue
            done('end_turn' if scenario == 'race' else 'cancelled')
    elif method == 'session/close':
        reply(request, {})
    elif request.get('id') == 40:
        if request['result']['outcome'].get('optionId') == 'allow':
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'ask', 'status': 'in_progress'})
            ask(scenario)
        else:
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'ask', 'status': 'failed'})
            done()
    elif request.get('id') == 41:
        if 'error' in request:
            # AGY asks in chat when the client refuses the form.
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'ask', 'status': 'completed'})
            text('Which database?')
            done()
            continue
        answer = request['result']
        if answer['action'] == 'cancel':
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'ask', 'status': 'failed'})
            continue
        update({'sessionUpdate': 'tool_call_update', 'toolCallId': 'ask', 'status': 'completed'})
        chosen = [f'{key}={"+".join(value) if isinstance(value, list) else value}'
                  for key, value in sorted(answer.get('content', {}).items())]
        text(' '.join(['question', answer['action'], *chosen]))
        done()
    elif request.get('id') in ['permission', 'permission-two']:
        if scenario == 'approval-finish':
            continue
        tool = 'file-two' if request['id'] == 'permission-two' else 'file'
        outcome = request['result']['outcome']
        if outcome == {'outcome': 'cancelled'}:
            update({'sessionUpdate': 'tool_call_update', 'toolCallId': tool, 'status': 'failed'})
            continue
        selected = outcome['optionId']
        assert outcome['outcome'] == 'selected' and selected in ['yes', 'always', 'no', 'never']
        allowed = selected in ['yes', 'always']
        update({'sessionUpdate': 'tool_call_update', 'toolCallId': tool,
                'status': 'completed' if allowed else 'failed'})
        if scenario == 'deny-auth':
            emit({'id': prompt_id, 'error': {'code': -32000, 'message': 'authentication required'}})
            continue
        if scenario != 'deny-empty':
            text('tool allowed' if allowed else 'permission denied')
        if scenario == 'approval-two':
            pending_approvals.discard(request['id'])
            if pending_approvals:
                continue
        if scenario == 'approval-interrupt':
            continue
        done()
    else:
        emit({'id': request['id'], 'error': {'code': -32601, 'message': 'Method not found'}})
