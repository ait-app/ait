#!/usr/bin/env python3
import json
import os
import signal
import sys
import time

args = sys.argv[1:]
scenario = os.environ.get('AGY_FIXTURE_SCENARIO', '')
conversation = '11111111-2222-4333-8444-555555555555'
if '--conversation' in args:
    conversation = args[args.index('--conversation') + 1]
model = args[args.index('--model') + 1] if '--model' in args else None

def emit(value):
    # SIGINT may interrupt another emission while Python's stdout buffer is locked.
    os.write(sys.stdout.fileno(), (json.dumps(value) + '\n').encode())

def log(value):
    path = os.environ.get('AGY_FIXTURE_LOG')
    if path:
        with open(path, 'a') as output:
            output.write(json.dumps(value) + '\n')

log({'args': args, 'hasEnvironment': os.environ.get('AGY_TEST_ENV') == 'test-only-value',
     'cwd': os.getcwd()})
if args == ['--version']:
    print('1.3.0')
    sys.exit(0)
USAGE = ['usage', '--output-format', 'json']
if scenario == 'signed-out':
    # Model listing and the usage subcommand fail silently; print/stream startup would
    # launch OAuth.
    if args not in (['models'], USAGE):
        log({'loginAttempt': True})
    # The output of AGY 1.6.4.
    if args == ['models']:
        sys.stderr.write('Fetching available models...\n')
    subject = 'account usage' if args == USAGE else 'available models'
    sys.stderr.write(f'Error: Please sign in to view {subject}. '
                     'Launch the CLI without arguments to sign in.\n')
    sys.exit(1)
if scenario == 'hung':
    time.sleep(600)
if scenario == 'malformed':
    print('{', flush=True)
    sys.exit(1)
if scenario == 'oversized':
    print('x' * (2 * 1024 * 1024), flush=True)
    sys.exit(1)
if args == ['models']:
    if scenario == 'model-failure':
        sys.exit(1)
    print('Fetching available models...')
    print('gemini-test-high\tGemini Test (High)')
    print('gemini-test-xhigh\tGemini Test (XHigh)')
    print('gemini-test-low\tGemini Test (Low)')
    print('claude-test-high\tClaude Test (High)')
    print('plain-test\tPlain Test')
    sys.exit(0)

if args == USAGE:
    if scenario == 'quota-auth-error':
        sys.stderr.write('authentication required; token=fixture-secret\n')
        sys.exit(1)
    if scenario == 'quota-error':
        emit({'status': 'ERROR', 'error': 'fixture-secret'})
        sys.exit(0)
    if scenario == 'quota-empty':
        emit({'status': 'SUCCESS', 'num_turns': 0,
              'command': {'name': 'usage', 'data': {'groups': []}}})
        sys.exit(0)
    remaining = float(os.environ.get('AGY_FIXTURE_REMAINING', '0.75'))
    emit({'status': 'SUCCESS', 'num_turns': 0, 'conversation_id': '',
          'command': {'name': 'usage', 'data': {'groups': [
              {'name': name, 'buckets': [
                  {'id': prefix + '-weekly', 'name': 'Weekly Limit Remaining',
                   'window': 'weekly', 'remaining_fraction': remaining,
                   'reset_time': '2026-10-20T12:00:00Z'},
                  {'id': prefix + '-5h', 'name': 'Five Hour Limit Remaining',
                   'window': '5h', 'remaining_fraction': remaining / 2,
                   'reset_time': '2026-10-14T12:00:00Z'}]}
              for prefix, name in [('gemini', 'Gemini Models'), ('3p', 'Claude and GPT models')]
          ]}}})
    sys.exit(0)

efforts = {'gemini-test': ['high', 'xhigh', 'low'], 'claude-test': ['high'], 'plain-test': []}
effort = args[args.index('--effort') + 1] if '--effort' in args else None
if model is not None and (model not in efforts or effort not in [None, *efforts[model]]):
    # The real CLI also accepts full variant slugs, but rejects them with another effort.
    emit({'event': 'result', 'result': {'conversation_id': '', 'status': 'ERROR',
        'response': '', 'error': 'invalid model selection'}})
    sys.exit(1)
init = {'cwd': os.getcwd(), 'permission_mode': 'request-review', 'tools': ['run_command']}
if model is not None:
    init['model'] = model
if scenario == 'wrong-model':
    init['model'] = 'foreign-model'
turns = 0
step_index = 0

def terminal(status, response, **fields):
    emit({'event': 'result', 'result': {'conversation_id': conversation, 'status': status,
        'response': response, 'num_turns': turns, 'usage': {'input_tokens': turns * 100,
            'output_tokens': turns * 10, 'cache_read_tokens': turns * 50}, **fields}})

def interrupted(signum, frame):
    if scenario == 'cancel-timeout':
        return
    if scenario == 'cancel-exit':
        sys.exit(1)
    terminal('ERROR', '', error='interrupted')
    sys.exit(1)

signal.signal(signal.SIGINT, interrupted)
# Install cancellation handling before advertising that the process is ready.
if scenario == 'closed-input':
    os.close(sys.stdin.fileno())
emit({'event': 'init', 'conversation_id': conversation, 'init': init})
if scenario == 'closed-input':
    time.sleep(600)
for line in sys.stdin:
    message = json.loads(line)
    log({'input': message})
    assert message['event'] == 'user'
    turns += 1
    if scenario == 'crash':
        sys.exit(1)
    content = message['message']['content']
    text = content if isinstance(content, str) else ''.join(block['text'] for block in content)
    if text == 'wait':
        time.sleep(600)
    if text == 'fail-once':
        terminal('ERROR', '', error='native failure')
        sys.exit(1)
    if text == 'malformed-once':
        print('{', flush=True)
        continue
    if text == 'crash-once':
        sys.exit(1)
    if text.startswith('protocol-'):
        update = {'conversation_id': conversation, 'state': 'ACTIVE',
                  'step_type': 'agent_response', 'step_index': 0}
        if text == 'protocol-foreign':
            update['conversation_id'] = 'fixture-secret'
        elif text == 'protocol-state':
            update['state'] = 'fixture-secret'
        elif text == 'protocol-text':
            update['text_delta'] = {'secret': 'fixture-secret'}
        elif text == 'protocol-tool':
            update.update(step_type='tool', tool_info='fixture-secret')
        elif text == 'protocol-event':
            emit({'event': 'init', 'secret': 'fixture-secret'})
            continue
        elif text == 'protocol-usage':
            terminal('SUCCESS', 'answer', usage={'input_tokens': -1})
            continue
        elif text == 'protocol-denials':
            terminal('SUCCESS', 'answer', denied_actions='fixture-secret')
            continue
        emit({'event': 'step_update', 'step_update': update})
        if text == 'protocol-unfinished':
            terminal('SUCCESS', 'fixture-secret')
        elif text == 'protocol-duplicate':
            update['state'] = 'DONE'
            emit({'event': 'step_update', 'step_update': update})
            emit({'event': 'step_update', 'step_update': update})
        continue
    if scenario == 'foreign':
        emit({'event': 'step_update', 'step_update': {'conversation_id': 'foreign',
            'state': 'DONE', 'step_type': 'agent_response', 'step_index': step_index}})
        continue
    if scenario == 'native-error':
        terminal('ERROR', '', error='Model gateway refused the request token=fixture-secret')
        continue
    if scenario == 'failure':
        terminal('ERROR', '')
        continue
    def step(kind, state, **fields):
        emit({'event': 'step_update', 'step_update': {'conversation_id': conversation,
            'step_index': step_index, 'state': state, 'step_type': kind, **fields}})
    if scenario in ('denied', 'denied-unfinished', 'denied-response', 'stderr-failure',
                    'stderr-flood', 'turn-malformed', 'empty-tool'):
        step('agent_response', 'DONE')
        step_index += 1
        step('tool', 'ACTIVE', tool_name='run_command', tool_info={
            'name': 'run_command', 'parameters': {'CommandLine': 'printf agy_diagnostic'}})
        if scenario == 'turn-malformed':
            print('{', flush=True)
            continue
        if scenario in ('stderr-failure', 'stderr-flood'):
            if scenario == 'stderr-flood':
                sys.stderr.write('x' * (512 * 1024) + '\n')
            sys.stderr.write('AGY_ERROR: {"message":"quota exceeded","token":"fixture-secret"}\n')
            sys.stderr.flush()
            sys.exit(3)
        if scenario != 'denied-unfinished':
            step('tool', 'DONE', tool_name='run_command', tool_info={
                'name': 'run_command', 'parameters': {'CommandLine': 'printf agy_diagnostic'}})
        step_index += 1
        if scenario == 'empty-tool':
            terminal('SUCCESS', 'Tool completed')
        else:
            sys.stderr.write('jetski: a tool required the "command" permission and was auto-denied.\n')
            sys.stderr.flush()
            terminal('SUCCESS', 'Command was denied' if scenario == 'denied-response' else '',
                     denied_actions=[{'action': 'command', 'display_name': 'RunCommand'}])
        continue
    if '--json-schema' in args and scenario != 'summary-tool':
        step('user_input', 'DONE')
        step_index += 1
        step('agent_response', 'DONE', text_delta='{"title":"Fixture summary"}')
        step_index += 1
        terminal('SUCCESS', '{"title":"Fixture summary"}',
                 structured_output={'title': 'Fixture summary'})
        continue
    step('user_input', 'DONE')
    step_index += 1
    step('tool', 'ACTIVE', tool_name='run_command', tool_info={
        'name': 'run_command', 'parameters': {'CommandLine': 'echo fixture'}})
    step('tool', 'DONE', tool_info={'output': 'fixture'})
    step_index += 1
    step('agent_response', 'ACTIVE', text_delta='Hello ')
    step('agent_response', 'DONE', text_delta='world')
    step_index += 1
    if scenario == 'compaction':
        step('checkpoint', 'ACTIVE')
    step('checkpoint', 'DONE')
    step_index += 1
    terminal('SUCCESS', 'Hello world')
