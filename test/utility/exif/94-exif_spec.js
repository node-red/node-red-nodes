
var fs = require("fs");
var helper = require("node-red-node-test-helper");
var path = require("path");
var proxyquire = require("proxyquire");
var ExifReader = require('exifreader');
// Uses the real exifreader unless a test sets stubTags (its load export cannot be stubbed by sinon)
var stubTags;
var exifNode = proxyquire('../../../utility/exif/94-exif.js', {
    exifreader: { load: function(data) { return stubTags || ExifReader.load(data); } }
});
var image = fs.readFileSync(path.join(__dirname,"test.jpeg"));

describe('exif node', function() {
    "use strict";

    beforeEach(function(done) {
        helper.startServer(done);
    });

    afterEach(function(done) {
        stubTags = undefined;
        helper.unload().then(function() {
            helper.stopServer(done);
        });
    });

    // Run a message through the node with ExifReader stubbed to return the given tag descriptions
    function extract(tags, check, done) {
        const loaded = {};
        Object.keys(tags).forEach(name => { loaded[name] = {description: tags[name]}; });
        stubTags = loaded;
        const flow = [{id:"exifNode1", type:"exif", wires:[["helperNode1"]]},
            {id:"helperNode1", type:"helper"}];
        helper.load(exifNode, flow, function() {
            const exifNode1 = helper.getNode("exifNode1");
            helper.getNode("helperNode1").on("input", function(msg) {
                try {
                    check(msg, exifNode1);
                    done();
                }
                catch (err) { done(err); }
            });
            exifNode1.receive({payload:Buffer.from("stubbed")});
        });
    }

    it('extracts location data from Exif data of JPEG', function(done) {
        // the jpg file is a single black dot but it was originally a photo taken at IBM Hursley
        var flow = [{id:"exifNode1", type:"exif", mode:"normal", property:"payload", wires:[["helperNode1"]]},
            {id:"helperNode1", type:"helper"}];

        helper.load(exifNode, flow, function() {
            var exifNode1 = helper.getNode("exifNode1");
            var helperNode1 = helper.getNode("helperNode1");

            helperNode1.on("input", function(msg) {
                msg.location.lat.should.equal(51.04364722222222); // this data is stored in the jpg file
                msg.location.lon.should.equal(-1.3152472222222222);
                done();
            });

            exifNode1.receive({payload:image});
        });
    });

    it('extracts location data in Southern and Eastern hemispheres', function(done) {
        extract({
            GPSLatitude: 50.95624, GPSLatitudeRef: "South latitude",
            GPSLongitude: 1.36701, GPSLongitudeRef: "East longitude"
        }, function(msg) {
            msg.location.lat.should.equal(-50.95624);
            msg.location.lon.should.equal(1.36701);
        }, done);
    });

    it('should report if not a jpeg', function(done) {
        // this time just use a buffer that isn't an jpeg image
        var data = Buffer.from("hello");
        var flow = [{id:"exifNode1", type:"exif", wires:[["helperNode1"]]},
            {id:"helperNode1", type:"helper"}];

        helper.load(exifNode, flow, function() {
            var exifNode1 = helper.getNode("exifNode1");
            var helperNode1 = helper.getNode("helperNode1");

            setTimeout(function() {
                var logEvents = helper.log().args.filter(function(evt) {
                    return evt[0].type == "exif";
                });
                logEvents.should.have.length(2);
                logEvents[1][0].should.have.a.property('msg');
                logEvents[1][0].msg.toString().should.startWith("Error: Invalid image format");
                done();
            },150);

            exifNode1.receive({payload:data});
        });
    });

    it('should report if bad payload', function(done) {
        var data = "hello";
        var flow = [{id:"exifNode1", type:"exif", wires:[["helperNode1"]]},
            {id:"helperNode1", type:"helper"}];

        helper.load(exifNode, flow, function() {
            var exifNode1 = helper.getNode("exifNode1");
            var helperNode1 = helper.getNode("helperNode1");

            setTimeout(function() {
                var logEvents = helper.log().args.filter(function(evt) {
                    return evt[0].type == "exif";
                });
                logEvents.should.have.length(2);
                logEvents[0][0].should.have.a.property('msg');
                logEvents[0][0].msg.toString().should.startWith("An error occurred while extracting Exif");
                done();
            },150);

            exifNode1.receive({payload:data});
        });
    });

    it('should report if no payload', function(done) {
        var data = Buffer.from("hello");
        var flow = [{id:"exifNode1", type:"exif", property:"payload", wires:[["helperNode1"]]},
            {id:"helperNode1", type:"helper"}];

        helper.load(exifNode, flow, function() {
            var exifNode1 = helper.getNode("exifNode1");
            var helperNode1 = helper.getNode("helperNode1");

            setTimeout(function() {
                var logEvents = helper.log().args.filter(function(evt) {
                    return evt[0].type == "exif";
                });
                logEvents.should.have.length(1);
                logEvents[0][0].should.have.a.property('msg');
                logEvents[0][0].msg.toString().should.startWith("No input received, ");
                done();
            },150);

            exifNode1.receive({topic:data});
        });
    });

    it('should not add a location if there is no latitude', function(done) {
        extract({GPSLongitude: 1.36701, GPSLongitudeRef: "West longitude"}, function(msg) {
            msg.should.not.have.property('location');
        }, done);
    });

    it('should not add a location if there is no longitude', function(done) {
        extract({GPSLatitude: 50.95624, GPSLatitudeRef: "North latitude"}, function(msg) {
            msg.should.not.have.property('location');
        }, done);
    });

    it('should report if unsure about location', function(done) {
        // both coordinates, but nothing to say which hemisphere they are in
        extract({GPSLatitude: 50.95624, GPSLongitude: 1.36701}, function(msg, node) {
            msg.should.not.have.property('location');
            node.log.calledWithMatch("The location of this image cannot be determined safely").should.be.true();
        }, done);
    });

    const gps = {
        GPSLatitude: 50.5, GPSLatitudeRef: "North latitude",
        GPSLongitude: 1.25, GPSLongitudeRef: "West longitude"
    };

    // Send msg through an exif node. Resolves with the node and the output msg (undefined if none)
    async function run(msg, config, tags) {
        if (tags) {
            stubTags = {};
            Object.keys(tags).forEach(name => { stubTags[name] = {description: tags[name]}; });
        }
        await helper.load(exifNode, [
            Object.assign({id:"exifNode1", type:"exif", wires:[["helperNode1"]]}, config),
            {id:"helperNode1", type:"helper"}
        ]);
        const node = helper.getNode("exifNode1");
        let output;
        helper.getNode("helperNode1").on("input", m => { output = m; });
        node.receive(msg);
        await new Promise(resolve => setTimeout(resolve, 50));
        return {node, output};
    }

    describe('worldmap mode', function() {
        const config = {mode:"worldmap"};
        const upload = content => ({payload:{action:"file", type:"image/jpeg", content:content}});

        it('sends the location as the payload for an uploaded image', async function() {
            const {output} = await run(upload(image.toString("base64")), config);
            output.payload.lat.should.equal(51.04364722222222);
            output.payload.lon.should.equal(-1.3152472222222222);
            output.should.not.have.property('location');
        });

        it('accepts an image buffer as the payload', async function() {
            const {output} = await run({payload:image}, config);
            output.payload.lat.should.equal(51.04364722222222);
        });

        it('sends an empty payload when there is no location', async function() {
            const {output} = await run(upload("aGVsbG8="), config, {Make:"Canon"});
            output.payload.should.deepEqual({});
        });

        it('ignores messages that are not image files', async function() {
            const {output, node} = await run({payload:{action:"file", type:"text/plain", content:"x"}}, config);
            (output === undefined).should.be.true();
            node.error.called.should.be.false();
        });
    });

    describe('TAK mode', function() {
        const config = {mode:"tak"};
        const event = data => ({payload:{event:{detail:{image:{'#text':data}}}}});

        it('moves the Exif data to msg.payload.exif', async function() {
            const {output} = await run(event(image.toString("base64")), config);
            output.payload.exif.should.have.property('GPSLatitude', 51.04364722222222);
            output.should.not.have.property('exif');
            output.location.lat.should.equal(51.04364722222222);
        });

        it('passes the message on without an error if the image cannot be read', async function() {
            const {output, node} = await run(event("aGVsbG8="), config);
            output.payload.should.not.have.property('exif');
            node.error.called.should.be.false();
        });
    });

    describe('input formats', function() {
        it('decodes a base64 data URI', async function() {
            const uri = "data:image/jpeg;base64," + image.toString("base64");
            const {output} = await run({payload:uri});
            output.location.lat.should.equal(51.04364722222222);
            output.payload.should.equal(uri);
        });

        it('reports an invalid payload type and sends nothing', async function() {
            const {output, node} = await run({payload:42});
            (output === undefined).should.be.true();
            node.error.calledWithMatch("Invalid payload received").should.be.true();
        });
    });

    describe('location details', function() {
        it('adds altitude, direction, field of view and icon', async function() {
            const tags = Object.assign({GPSAltitude:"50 m", GPSImgDirection:267, FocalLengthIn35mmFilm:18}, gps);
            const {output} = await run({payload:image}, {}, tags);
            output.location.alt.should.equal(50);
            output.location.arc.pan.should.equal(267);
            output.location.arc.fov.should.be.approximately(90, 1e-9);
            output.location.icon.should.equal("fa-camera fa-lg");
        });

        ["DJI", "Potensic", "Parrot"].forEach(function(make) {
            it('uses a drone icon and gimbal direction for ' + make, async function() {
                const {output} = await run({payload:image}, {}, Object.assign({Make:make, GimbalYawDegree:12}, gps));
                output.location.icon.should.equal("quad");
                output.location.arc.pan.should.equal(12);
            });
        });

        it('takes the name from msg.filename and adds the timestamp and caption', async function() {
            const tags = Object.assign({DateTimeOriginal:"2026:01:02 03:04:05", ImageDescription:"A dot"}, gps);
            const {output} = await run({payload:image, filename:"/tmp/photos/dot.jpg"}, {}, tags);
            output.location.name.should.equal("dot.jpg");
            output.location.popup.should.startWith("Caption: A dot<br/>Timestamp: 2026:01:02 03:04:05<br/><img ");
            output.location.popup.should.endWith("Lat, Lon: 50.5, -1.25");
        });

        it('names the location from the make and time without a filename', async function() {
            const tags = Object.assign({Make:"Canon", DateTimeOriginal:"2026:01:02 03:04:05"}, gps);
            const {output} = await run({payload:image}, {}, tags);
            output.location.name.should.equal("Canon_2026:01:02 03:04:05");
        });
    });
});
