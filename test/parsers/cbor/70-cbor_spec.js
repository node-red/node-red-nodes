
var assert = require('assert');
var cbor = require('cbor-x');
var should = require("should");
var helper = require("node-red-node-test-helper");
var testNode = require('../../../parsers/cbor/70-cbor.js');

describe('cbor node', function() {
    "use strict";

    beforeEach(function(done) {
        helper.startServer(done);
    });

    afterEach(function(done) {
        helper.unload().then(function() {
            helper.stopServer(done);
        });
    });

    it("should be loaded with correct defaults", function(done) {
        var flow = [{"id":"n1", "type":"cbor", "name":"cbor1", "wires":[[]]}];
        helper.load(testNode, flow, function() {
            var n1 = helper.getNode("n1");
            n1.should.have.property("name", "cbor1");
            done();
        });
    });

    var buf;

    it('should pack an object', function(done) {
        var flow = [{"id":"n1", "type":"cbor", wires:[["n2"]] },
            {id:"n2", type:"helper"}];
        helper.load(testNode, flow, function() {
            var n1 = helper.getNode("n1");
            var n2 = helper.getNode("n2");
            n2.on("input", function(msg) {
                msg.should.have.a.property("payload");
                msg.payload.should.be.a.Object;
                msg.payload.should.have.length(47);
                buf = msg.payload;
                done();
            });
            n1.emit("input", {payload:{A:1, B:"string", C:true, D:[1,true,"string"], E:{Y:9,Z:"string"}}});
        });
    });

    it('should unpack a Buffer', function(done) {
        var flow = [{"id":"n1", "type":"cbor", wires:[["n2"]] },
            {id:"n2", type:"helper"} ];
        helper.load(testNode, flow, function() {
            var n1 = helper.getNode("n1");
            var n2 = helper.getNode("n2");
            n2.on("input", function(msg) {
                msg.should.have.a.property("payload");
                msg.payload.should.have.a.property("A",1);
                msg.payload.should.have.a.property("B",'string');
                msg.payload.should.have.a.property("C",true);
                msg.payload.should.have.a.property("D",[1,true,"string"]);
                msg.payload.should.have.a.property("E");
                msg.payload.E.should.have.a.property("Y",9);
                msg.payload.E.should.have.a.property("Z","string");
                done();
            });
            n1.emit("input", {payload:buf});
        });
    });

    it('should error if the buffer fails to decode', function(done) {
        buf[0] = 0x87;
        var flow = [{"id":"n1", "type":"cbor", wires:[["n2"]] },
            {id:"n2", type:"helper"} ];
        helper.load(testNode, flow, function() {
            var n1 = helper.getNode("n1");
            var n2 = helper.getNode("n2");
            n2.on("input", function(msg) {
                done("should not get here if there is an error.");
            });
            setTimeout(function() {
                done();
            }, 25);
            n1.emit("input", {payload:buf});
        });
    });

    it('ignore msg with no payload', function(done) {
        var flow = [{"id":"n1", "type":"cbor", wires:[["n2"]] },
            {id:"n2", type:"helper"} ];
        helper.load(testNode, flow, function() {
            var n1 = helper.getNode("n1");
            var n2 = helper.getNode("n2");
            n2.on("input", function(msg) {
                done("should not get here with no payload.");
            });
            setTimeout(function() {
                done();
            }, 25);
            n1.emit("input", {topic:1});
        });
    });

    var cases = [
        ['object', {timestamp: BigInt('9007199254740993')}],
        ['array', [BigInt('9007199254740993'), BigInt('-9007199254740993')]],
        ['nested object', {readings: [{value: BigInt('9007199254740993')}]}],
        ['standalone integer', BigInt('9007199254740993')],
        ['ordinary object', {value: 42, text: 'reading'}]
    ];
    cases.forEach(function(testCase) {
        ['encode', 'decode'].forEach(function(direction) {
            it('should ' + direction + ' a ' + testCase[0] + ' without losing precision or reporting an error', function(done) {
                helper.load(testNode, [
                    {id:'n1', type:'cbor', wires:[['n2']]},
                    {id:'n2', type:'helper'}
                ], function() {
                    var n1 = helper.getNode('n1');
                    var n2 = helper.getNode('n2');
                    n2.on('input', function(msg) {
                        try {
                            var result = direction === 'encode' ? cbor.decode(msg.payload) : msg.payload;
                            assert.deepStrictEqual(result, testCase[1]);
                            assert.strictEqual(n1.error.called, false);
                            assert.match(n1.status.lastCall.args[0].text, direction === 'encode' ? /o->b/ : /b->o/);
                            done();
                        } catch (err) { done(err); }
                    });
                    try {
                        n1.emit('input', {payload: direction === 'encode' ? testCase[1] : cbor.encode(testCase[1])});
                        if (direction === 'encode' && n1.error.called) {
                            done(new Error(String(n1.error.lastCall.args[0])));
                        }
                    } catch (err) { done(err); }
                });
            });
        });
    });

    it('should preserve an error for genuinely invalid CBOR', function(done) {
        helper.load(testNode, [
            {id:'n1', type:'cbor', wires:[['n2']]},
            {id:'n2', type:'helper'}
        ], function() {
            var n1 = helper.getNode('n1');
            n1.emit('input', {payload:Buffer.from([0x1a, 0x00])});
            try {
                assert.strictEqual(n1.error.calledOnce, true);
                assert.strictEqual(n1.status.lastCall.args[0].text, 'not a cbor buffer');
                assert.strictEqual(n1.send.called, false);
                done();
            } catch (err) { done(err); }
        });
    });
});
