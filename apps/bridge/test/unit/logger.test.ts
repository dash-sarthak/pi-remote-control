import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger, forComponent } from '../../src/logging/logger.js';
import { assertMatches } from '../support/match.js';

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    component: 'root',
    level: 'debug',
    write: (line) => lines.push(line),
  });
  return { lines, logger };
}

/** Number of `"component"` keys in one raw JSON line. */
function componentKeys(line: string): number {
  return line.split('"component":').length - 1;
}

describe('Given the bridge logger', () => {
  it('when the root logger writes, then the line has exactly one component, the root one', () => {
    const { lines, logger } = capture();
    logger.info('hello');
    assert.equal(lines.length, 1);
    assert.equal(componentKeys(lines[0] ?? ''), 1);
    assertMatches(JSON.parse(lines[0] ?? ''), { component: 'root', msg: 'hello' });
  });

  it('when a logger is made for another component, then its lines carry only that component', () => {
    const { lines, logger } = capture();
    forComponent(logger, 'bridge-server').info({ port: 1 }, 'listening');
    assert.equal(componentKeys(lines[0] ?? ''), 1);
    assertMatches(JSON.parse(lines[0] ?? ''), {
      component: 'bridge-server',
      port: 1,
      msg: 'listening',
    });
  });

  it('when that logger gets further bindings, then the component is kept and still written once', () => {
    const { lines, logger } = capture();
    forComponent(logger, 'session-registry').child({ piCommand: 'pi' }).warn('exited');
    logger.info('root again');
    assert.deepEqual(lines.map(componentKeys), [1, 1]);
    const [first, second] = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    assertMatches(first, { component: 'session-registry', piCommand: 'pi', msg: 'exited' });
    assertMatches(second, { component: 'root', msg: 'root again' });
  });
});
