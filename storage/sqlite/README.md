node-red-node-sqlite
====================

A Node-Red node to read and write a local sqlite database.

Install
-------

Run the following command in your Node-RED user directory - typically `~/.node-red`

    npm i node-red-node-sqlite

**Breaking - v4.x**

  - Uses the SQLite built into Node.js (`node:sqlite`), so there is nothing to compile. Requires Node.js 22.18 or later.
  - Queries now run synchronously: a slow query, or waiting on a locked database, pauses the whole of Node-RED until it finishes.
  - Some Node.js versions log a warning that SQLite is experimental.
  - The bundled SQLite version and compile options are those of your Node.js, and extensions must be compatible with it.

Usage
-----

Allows access to a SQLite database.

SQL Query sets how the query is passed to the node.

SQL Query Via msg.topic and Fixed Statement returns all the rows from a single statement run against the configured database.
This does allow INSERTS, UPDATES and DELETES. By its very nature it is SQL injection... so be careful out there...

SQL Type Prepared Statement also returns all rows but sanitizes parameters passed, eliminating the possibility of SQL injection.

SQL Type Batch without response runs all SQL statements in the provided string. No result rows are returned.

When using Via msg.topic or Batch without response msg.topic must hold the query for the database.

When using Via msg.topic, parameters can be passed in the query using a msg.payload array. Ex:

```
msg.topic = `INSERT INTO user_table (name, surname) VALUES ($name, $surname)`
msg.payload = ["John", "Smith"]
return msg;
```

When using Normal or Prepared Statement, the query must be entered in the node config.

Pass in the parameters as an object in msg.params for Prepared Statement. Ex:
```
msg.params = {
    $id:1,
    $name:"John Doe"
}
```
Parameter object names must match parameters set up in the Prepared Statement. If you get the error SQLITE_RANGE: bind or column index out of range be sure to include $ on the parameter object key.
The SQL query for the example above could be: insert into user_table (user_id, user) VALUES ($id, $name);

Using any SQL Query, the result is returned in msg.payload

Typically the returned payload will be an array of the result rows, (or an error).

You can load SQLite extensions by inputting a msg.extension property containing the full path and filename.

The reconnect timeout in milliseconds can be changed by adding a line to `settings.js`

`sqliteReconnectTime: 20000,`

