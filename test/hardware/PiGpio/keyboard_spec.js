var assert = require('assert');
var EventEmitter = require('events');
var fs = require('fs');
var os = require('os');
var path = require('path');
var childProcess = require('child_process');
var proxyquire = require('proxyquire');
var sinon = require('sinon');
var helper = require('node-red-node-test-helper');

var reader = path.resolve(__dirname, '../../../hardware/PiGpio/nrgpio.py');
var fixture = path.join(__dirname, 'keyboard_fixture.py');

describe('Pi keyboard diagnostics', function() {
    var directory, permissionError, children, node, clock;
    before(function(done) { helper.startServer(done); });
    after(function(done) { helper.stopServer(done); });
    beforeEach(function(done) {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-keyboard-'));
        var eventFile = path.join(directory, 'event');
        fs.writeFileSync(eventFile, '');
        fs.chmodSync(eventFile, 0);
        permissionError = childProcess.spawnSync('python3', [fixture, reader, eventFile, 'denied'], {encoding:'utf8'});
        children = [];
        var rpiNode = proxyquire('../../../hardware/PiGpio/36-rpi-gpio.js', {
            child_process: {
                execSync: function() {},
                exec: function(command, callback) { callback(null, '{"TYPE":"test"}', ''); },
                spawn: function() {
                    var child = new EventEmitter();
                    child.stdout = new EventEmitter();
                    child.stderr = new EventEmitter();
                    child.kill = function() { child.emit('close', 0); };
                    children.push(child);
                    return child;
                }
            }
        });
        helper.settings({verbose:false});
        helper.load(rpiNode, [{id:'keyboard',type:'rpi-keyboard'}], function() {
            node = helper.getNode('keyboard');
            sinon.spy(node, 'send');
            clock = sinon.useFakeTimers({toFake:['setTimeout', 'clearTimeout']});
            done();
        });
    });
    afterEach(function() {
        clock.restore();
        fs.chmodSync(path.join(directory, 'event'), 0o600);
        fs.unlinkSync(path.join(directory, 'event'));
        fs.rmdirSync(directory);
        return helper.unload();
    });
    function fail(child, message) {
        // Pipe delivery can split a diagnostic across several chunks.
        child.stderr.emit('data', Buffer.from(message.slice(0, 10)));
        child.stderr.emit('data', Buffer.from(message.slice(10)));
        child.emit('close', 1);
    }
    it('preserves a permission failure without a secondary exception', function() {
        assert.strictEqual(permissionError.status, 1);
        assert(permissionError.stderr.includes('Permission denied'));
        assert(!permissionError.stderr.includes('NameError'), permissionError.stderr);
    });
    it('still reads key events and exits cleanly at end of input', function() {
        var eventFile = path.join(directory, 'event');
        fs.chmodSync(eventFile, 0o600);
        var packed = childProcess.spawnSync('python3', ['-c',
            'import struct,sys; sys.stdout.buffer.write(struct.pack("llHHI", 0, 0, 1, 30, 1))']);
        fs.writeFileSync(eventFile, packed.stdout);
        var result = childProcess.spawnSync('python3', [fixture, reader, eventFile, 'read'], {encoding:'utf8'});
        assert.strictEqual(result.status, 0, result.stderr);
        assert.strictEqual(result.stdout, '30,1\n0,0\n');
        assert.strictEqual(result.stderr, '');
    });
    it('reports the error with verbose logging disabled and suppresses retry duplicates', function() {
        fail(children[0], permissionError.stderr);
        assert.strictEqual(node.error.callCount, 1);
        assert(node.error.firstCall.args[0].includes('Permission denied'));
        clock.tick(2000);
        fail(children[1], permissionError.stderr);
        assert.strictEqual(node.error.callCount, 1);
        clock.tick(2000);
    });
    it('reports a fresh failure after successful key input', function() {
        fail(children[0], permissionError.stderr);
        clock.tick(2000);
        children[1].stdout.emit('data', Buffer.from('30,1\n'));
        assert.deepStrictEqual(node.send.lastCall.args[0], {topic:'pi/key', payload:30, action:'down'});
        fail(children[1], permissionError.stderr);
        assert.strictEqual(node.error.callCount, 2);
        clock.tick(2000);
    });
    it('keeps suppressing the same error across an empty stream', function() {
        fail(children[0], permissionError.stderr);
        clock.tick(2000);
        children[1].stdout.emit('data', Buffer.from('0,0\n'));
        children[1].emit('close', 0);
        clock.tick(2000);
        fail(children[2], permissionError.stderr);
        assert.strictEqual(node.error.callCount, 1);
        clock.tick(2000);
    });
    it('reports a different error on the next attempt', function() {
        fail(children[0], permissionError.stderr);
        clock.tick(2000);
        fail(children[1], 'Failed to read keyboard: device disappeared\n');
        assert.strictEqual(node.error.callCount, 2);
        clock.tick(2000);
    });
});
