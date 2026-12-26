const assert = require("assert");
const helper = require("node-red-node-test-helper");
const sinon = require("sinon");
const SunCalc = require("suncalc");
const suncalcNode = require("../../../time/suncalc/79-suncalc.js");

helper.init(require.resolve("node-red"));

describe("suncalc node", function() {
    const hursley = {lat:"51.025", lon:"-1.4"};
    const noon = "2026-06-21T12:00:00Z";
    const midnight = "2026-06-21T00:00:00Z";
    const minute = 60000;
    let clock;

    beforeEach(function(done) {
        helper.startServer(done);
    });

    afterEach(async function() {
        await helper.unload();
        if (clock) { clock.restore(); clock = undefined; }
        await new Promise(resolve => helper.stopServer(resolve));
    });

    // Load a node with the clock set to `when`. Time then only moves when the test ticks the clock
    async function load(when, config) {
        clock = sinon.useFakeTimers({now:new Date(when).getTime(),
            toFake:["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"]});
        await helper.load(suncalcNode, [
            Object.assign({id:"n", type:"sunrise", start:"sunrise", end:"sunset", wires:[["every"], ["change"]]}, hursley, config),
            {id:"every", type:"helper"},
            {id:"change", type:"helper"}
        ]);
        const every = [], change = [];
        helper.getNode("every").on("input", msg => every.push(msg));
        helper.getNode("change").on("input", msg => change.push(msg));
        // move the clock on, then let Node-RED deliver the messages
        const tick = async ms => {
            clock.tick(ms);
            for (let i = 0; i < 5; i++) { await new Promise(resolve => setImmediate(resolve)); }
        };
        return {node:helper.getNode("n"), every, change, tick};
    }

    // Load and run the startup tick, returning the message it sent
    async function first(when, config) {
        const run = await load(when, config);
        await run.tick(500);
        return run.every[0];
    }

    const lastStatus = node => node.status.thisValues
        .map((self, i) => self === node ? node.status.args[i][0] : null).filter(Boolean).pop();

    // the event time, cut to the whole minute as the node does
    const eventTime = name => {
        const time = SunCalc.getTimes(new Date(noon), hursley.lat, hursley.lon)[name].getTime();
        return time - (time % minute);
    };

    describe("day and night", function() {
        it("sends 1 and shows a day status in daylight", async function() {
            const run = await load(noon);
            await run.tick(500);
            assert.strictEqual(run.every[0].payload, 1);
            assert.strictEqual(run.every[0].topic, "sun");
            assert.deepStrictEqual(lastStatus(run.node), {fill:"yellow", shape:"dot", text:"sunrise.dayState"});
        });

        it("sends 0 and shows a night status at night", async function() {
            const run = await load(midnight);
            await run.tick(500);
            assert.strictEqual(run.every[0].payload, 0);
            assert.deepStrictEqual(lastStatus(run.node), {fill:"blue", shape:"dot", text:"sunrise.nightState"});
        });

        // local solar noon is about 12:00 UTC less 4 minutes per degree east
        [["New Zealand", -41.3, 174.8, "00:20"], ["Japan", 35.7, 139.7, "02:40"],
            ["California", 37.8, -122.4, "20:10"], ["Hawaii", 21.3, -157.9, "22:30"]
        ].forEach(function([place, lat, lon, localNoon]) {
            it("gets day and night right in " + place, async function() {
                const when = new Date("2026-03-20T" + localNoon + ":00Z").getTime();
                const run = await load(when, {lat, lon});
                await run.tick(500);
                await run.tick(12 * 60 * minute);
                assert.strictEqual(run.every[0].payload, 1);
                assert.strictEqual(run.every[run.every.length - 1].payload, 0);
            });
        });

        it("works with each of the start and end events", async function() {
            const starts = ["nightEnd", "nauticalDawn", "dawn", "sunrise", "sunriseEnd", "goldenHourEnd"];
            const ends = ["goldenHour", "sunsetStart", "sunset", "dusk", "nauticalDusk", "night"];
            const times = SunCalc.getTimes(new Date("2026-03-20T12:00:00Z"), hursley.lat, hursley.lon);
            starts.concat(ends).forEach(name => assert.ok(!isNaN(times[name]), name));
        });
    });

    describe("outputs", function() {
        it("sends nothing before the startup delay", async function() {
            const run = await load(noon);
            await run.tick(499);
            assert.strictEqual(run.every.length, 0);
        });

        it("sends every minute on the first output only", async function() {
            const run = await load(noon);
            await run.tick(500);
            await run.tick(2 * minute);
            assert.strictEqual(run.every.length, 3);
            assert.strictEqual(run.change.length, 0);
        });

        it("also sends on the second output at startup if asked", async function() {
            const run = await load(noon, {sendAtStartup:true});
            await run.tick(500);
            assert.strictEqual(run.every.length, 1);
            assert.strictEqual(run.change.length, 1);
        });

        [["sunrise", 0, 1], ["sunset", 1, 0]].forEach(function([event, before, after]) {
            it("sends once on the second output at " + event, async function() {
                const run = await load(eventTime(event) - minute);
                await run.tick(500);
                await run.tick(5 * minute);
                assert.strictEqual(run.every[0].payload, before);
                assert.deepStrictEqual(run.change.map(msg => msg.payload), [after]);
            });
        });

        it("stops sending when closed", async function() {
            const run = await load(noon);
            await helper.unload();
            await run.tick(5 * minute);
            assert.strictEqual(run.every.length, 0);
            assert.strictEqual(clock.countTimers(), 0);
        });
    });

    describe("offsets", function() {
        it("moves msg.start and msg.end by the offsets in minutes", async function() {
            const msg = await first(noon, {soff:"30", eoff:"-45"});
            assert.strictEqual(msg.start.getTime(), eventTime("sunrise") + 30 * minute);
            assert.strictEqual(msg.end.getTime(), eventTime("sunset") - 45 * minute);
        });

        it("stays at night until the start offset has passed", async function() {
            const msg = await first(eventTime("sunrise") + 20 * minute, {soff:30});
            assert.strictEqual(msg.payload, 0);
        });

        it("stays in day until the end offset has passed", async function() {
            const msg = await first(eventTime("sunset") + 20 * minute, {eoff:30});
            assert.strictEqual(msg.payload, 1);
        });
    });

    describe("sun and moon data", function() {
        it("gives the sun position in degrees", async function() {
            const msg = await first(noon);
            // midsummer noon: 90 - latitude + 23.4
            assert.ok(Math.abs(msg.sun.altitude - 62.4) < 0.5, msg.sun.altitude);
        });

        it("gives the moon position, angles in degrees and illumination", async function() {
            const msg = await first(noon);
            const position = SunCalc.getMoonPosition(msg.now, hursley.lat, hursley.lon);
            ["altitude", "azimuth", "parallacticAngle"].forEach(key => {
                assert.ok(Math.abs(msg.moon[key] - position[key] * 180 / Math.PI) < 1e-9, key);
            });
            assert.strictEqual(msg.moon.distance, position.distance);
            assert.ok(msg.moon.fraction >= 0 && msg.moon.fraction <= 1);
        });

        // dates of the phases in the 2026 lunar month starting 17 June
        [["2026-06-15", "new"], ["2026-06-18", "wax-cres"], ["2026-06-21T22:00", "first-quart"],
            ["2026-06-25", "wax-gibb"], ["2026-06-30", "full"], ["2026-07-04", "wan-gibb"],
            ["2026-07-07T20:00", "third-quart"], ["2026-07-11", "wan-cres"]
        ].forEach(function([date, icon]) {
            it("uses the " + icon + " moon icon", async function() {
                const msg = await first(date.length === 10 ? date + "T00:00:00Z" : date + ":00Z");
                assert.strictEqual(msg.moon.icon, "wi-moon-" + icon, "phase " + msg.moon.phase);
            });
        });
    });

    describe("polar regions", function() {
        const svalbard = {lat:"78.2", lon:"15.6"};

        it("sends 1 during the midnight sun", async function() {
            const msg = await first(midnight, svalbard);
            assert.strictEqual(msg.payload, 1);
        });

        it("sends 0 with a night status during the polar night", async function() {
            const run = await load("2026-12-21T12:00:00Z", svalbard);
            await run.tick(500);
            assert.strictEqual(run.every[0].payload, 0);
            assert.strictEqual(lastStatus(run.node).text, "sunrise.nightState");
            assert.ok(isNaN(run.every[0].start) && isNaN(run.every[0].end));
        });

        // at 65 north in June the sun sets, but never gets 18 degrees below the horizon
        it("copes with a missing start event when there is an end event", async function() {
            const config = {lat:"65", lon:"0", start:"nightEnd", end:"sunset"};
            const msg = await first("2026-06-21T12:00:00Z", config);
            assert.ok(isNaN(msg.start) && !isNaN(msg.end));
            assert.strictEqual(msg.payload, 1);
        });

        it("copes with a missing end event when there is a start event", async function() {
            const config = {lat:"65", lon:"0", start:"sunrise", end:"night"};
            const msg = await first("2026-06-21T12:00:00Z", config);
            assert.ok(!isNaN(msg.start) && isNaN(msg.end));
            assert.strictEqual(msg.payload, 1);
        });

        // at 65 north in December the sun rises, but never gets 6 degrees above the horizon
        it("sends 0 when the sun never gets high enough for the chosen events", async function() {
            const config = {lat:"65", lon:"0", start:"goldenHourEnd", end:"goldenHour"};
            const msg = await first("2026-12-21T12:00:00Z", config);
            assert.strictEqual(msg.payload, 0);
        });
    });
});
