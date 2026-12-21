module.exports = function(RED) {
    "use strict";
    var reconnect = RED.settings.sqliteReconnectTime || 20000;
    var fs = require('fs');
    var { DatabaseSync } = require('node:sqlite');

    var errorCodes = ['ERROR','INTERNAL','PERM','ABORT','BUSY','LOCKED','NOMEM','READONLY','INTERRUPT','IOERR',
        'CORRUPT','NOTFOUND','FULL','CANTOPEN','PROTOCOL','EMPTY','SCHEMA','TOOBIG','CONSTRAINT','MISMATCH',
        'MISUSE','NOLFS','AUTH','FORMAT','RANGE','NOTADB'];

    // keep the "SQLITE_XXX: message" errors that the sqlite3 module produced
    function sqliteError(err) {
        if (/^Unknown named parameter/.test(err.message)) { return rangeError(); }
        if (err.code !== 'ERR_SQLITE_ERROR') { return err; }
        var errno = err.errcode & 0xff;
        var code = 'SQLITE_' + (errorCodes[errno - 1] || 'ERROR');
        var e = new Error(code + ': ' + err.message);
        e.code = code;
        e.errno = errno;
        return e;
    }

    function rangeError() {
        var e = new Error('SQLITE_RANGE: column index out of range');
        e.code = 'SQLITE_RANGE';
        e.errno = 25;
        return e;
    }

    function toSqlite(v) {
        if (v === null || v === undefined) { return null; }
        if (typeof v === 'boolean') { return v ? 1n : 0n; }
        // node:sqlite binds all numbers as floating point, so 1 would be stored in a TEXT column as "1.0"
        if (typeof v === 'number') { return v === (v | 0) ? BigInt(v) : v; }
        if (typeof v === 'string' || typeof v === 'bigint' || ArrayBuffer.isView(v)) { return v; }
        if (v instanceof Date) { return v.getTime(); }
        return String(v);
    }

    // The parameters of the first statement, in SQLite index order. null = anonymous "?"
    function parameterNames(sql) {
        var tokens = /'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|;|\?\d*|[$:@][\w$]+|[\w$]+/g;
        var names = [];
        var match;
        while ((match = tokens.exec(sql)) !== null) {
            var t = match[0];
            if (t === ';') { break; }
            if (/^\?\d+$/.test(t)) { names[t.slice(1) - 1] = t; } // ?NNN sets its own position
            else if (t === '?') { names.push(null); }
            else if ('$:@'.includes(t[0]) && !names.includes(t)) { names.push(t); }
        }
        return names;
    }

    // Turn msg.payload / msg.params into the arguments for statement.all()
    function bindArguments(sql, params) {
        if (params === null || typeof params !== 'object') { return []; }
        if (Array.isArray(params)) {
            // node:sqlite only binds "?" by position, so named parameters have to be matched up here
            var names = parameterNames(sql);
            if (params.length > names.length) { throw rangeError(); }
            var named = {};
            var anonymous = [];
            names.forEach(function(name, i) {
                var value = i < params.length ? toSqlite(params[i]) : null;
                if (name === null) { anonymous.push(value); }
                else { named[name] = value; }
            });
            return [named, ...anonymous];
        }
        var values = {};
        Object.keys(params).forEach(function(key) { values[/^\d+$/.test(key) ? '?' + key : key] = toSqlite(params[key]); });
        return [values];
    }

    function fromSqlite(row) {
        var result = {};
        Object.keys(row).forEach(function(key) {
            var v = row[key];
            if (typeof v === 'bigint') { v = Number(v); }
            else if (v instanceof Uint8Array) { v = Buffer.from(v.buffer, v.byteOffset, v.byteLength); }
            result[key] = v;
        });
        return result;
    }

    function SqliteNodeDB(n) {
        RED.nodes.createNode(this,n);

        this.dbname = n.db;
        this.mod = n.mode;
        this.ext = n.ext;
        var node = this;

        node.open = function() {
            // node:sqlite has no "open read-write but do not create" flag
            if (node.mod === "RW" && node.dbname !== ":memory:" && node.dbname !== "" && !fs.existsSync(node.dbname)) {
                throw new Error("SQLITE_CANTOPEN: unable to open database file");
            }
            // these options match the behaviour of the sqlite3 module
            return new DatabaseSync(node.dbname, {
                readOnly: node.mod === "RO",
                allowExtension: !!node.ext,
                timeout: 1000,
                enableForeignKeyConstraints: false,
                enableDoubleQuotedStringLiterals: true,
                defensive: false
            });
        }

        node.doConnect = function() {
            if (node.db) { return; }
            clearTimeout(node.tick);
            try {
                node.db = node.open();
                node.log("opened "+node.dbname+" ok");
            }
            catch(err) {
                node.error("failed to open "+node.dbname+" : "+sqliteError(err).message);
                node.tick = setTimeout(function() { node.doConnect(); }, reconnect);
            }
        }

        function connected() {
            if (!node.db) { throw new Error("SQLITE_CANTOPEN: database is not open"); }
            return node.db;
        }

        // Run the first statement in sql and return all the rows
        node.all = function(sql, params) {
            var statement = connected().prepare(sql);
            statement.setReadBigInts(true);
            statement.setAllowBareNamedParameters(false);
            return statement.all(...bindArguments(sql, params)).map(fromSqlite);
        }

        node.exec = function(sql) { connected().exec(sql); }

        node.loadExtension = function(file) { connected().loadExtension(file); }

        node.on('close', function (done) {
            clearTimeout(node.tick);
            try {
                if (node.db) { node.db.close(); }
                node.db = null;
                done();
            }
            catch(err) { done(err); }
        });
    }
    RED.nodes.registerType("sqlitedb",SqliteNodeDB);


    function SqliteNodeIn(n) {
        RED.nodes.createNode(this,n);
        this.mydb = n.mydb;
        this.sqlquery = n.sqlquery||"msg.topic";
        this.sql = n.sql;
        this.mydbConfig = RED.nodes.getNode(this.mydb);
        var node = this;
        node.status({});

        if (node.mydbConfig) {
            node.mydbConfig.doConnect();
            node.status({fill:"green",shape:"dot",text:this.mydbConfig.mod});
            var bind = [];

            // run a database operation, then send the result or report the error
            var run = function(msg, operation) {
                try {
                    msg.payload = operation();
                }
                catch(err) {
                    node.error(sqliteError(err), msg);
                    return;
                }
                node.send(msg);
            }

            var doQuery = function(msg) {
                bind = []
                if (node.sqlquery == "msg.topic") {
                    if (typeof msg.topic === 'string') {
                        if (msg.topic.length > 0) {
                            if (Array.isArray(msg.payload)) {
                                if (msg.payload.length === (msg.topic.split('$').length - 1) ) { bind = msg.payload; }
                                else { bind = []; }
                            }
                            run(msg, () => node.mydbConfig.all(msg.topic, bind));
                        }
                    }
                    else {
                        node.error("msg.topic : the query is not defined as a string",msg);
                        node.status({fill:"red",shape:"dot",text:"msg.topic error"});
                    }
                }
                if (node.sqlquery == "batch") {
                    if (typeof msg.topic === 'string') {
                        if (msg.topic.length > 0) {
                            run(msg, () => { node.mydbConfig.exec(msg.topic); return []; });
                        }
                    }
                    else {
                        node.error("msg.topic : the query is not defined as string", msg);
                        node.status({fill:"red", shape:"dot",text:"msg.topic error"});
                    }
                }
                if (node.sqlquery == "fixed") {
                    if (typeof node.sql === 'string') {
                        if (node.sql.length > 0) {
                            run(msg, () => node.mydbConfig.all(node.sql, bind));
                        }
                    }
                    else {
                        if (node.sql === null || node.sql == "") {
                            node.error("SQL statement config not set up",msg);
                            node.status({fill:"red",shape:"dot",text:"SQL config not set up"});
                        }
                    }
                }
                if (node.sqlquery == "prepared") {
                    if (typeof node.sql === 'string' && typeof msg.params !== "undefined" && typeof msg.params === "object") {
                        if (node.sql.length > 0) {
                            run(msg, () => node.mydbConfig.all(node.sql, msg.params));
                        }
                    }
                    else {
                        if (node.sql === null || node.sql == "") {
                            node.error("Prepared statement config not set up",msg);
                            node.status({fill:"red",shape:"dot",text:"Prepared statement not set up"});
                        }
                        if (typeof msg.params == "undefined") {
                            node.error("msg.params not passed");
                            node.status({fill:"red",shape:"dot",text:"msg.params not defined"});
                        }
                        else if (typeof msg.params != "object") {
                            node.error("msg.params not an object");
                            node.status({fill:"red",shape:"dot",text:"msg.params not an object"});
                        }
                    }
                }
            }

            node.on("input", function(msg) {
                if (msg.hasOwnProperty("extension")) {
                    if (!node.mydbConfig.ext) {
                        node.error("Extensions not allowed",msg);
                        return;
                    }
                    try {
                        node.mydbConfig.loadExtension(msg.extension);
                    }
                    catch(err) {
                        node.error(err,msg);
                        return;
                    }
                    doQuery(msg);
                }
                else { doQuery(msg); }
            });
        }
        else {
            node.error("Sqlite database not configured");
        }
    }
    RED.nodes.registerType("sqlite",SqliteNodeIn);
}
