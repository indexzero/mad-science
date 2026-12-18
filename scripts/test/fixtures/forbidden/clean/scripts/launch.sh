#!/bin/bash
# No safaridriver, no --remote-debugging-port, no --proxy-server here.
open -g -n "$1" --args --root "$2" --url "http://127.0.0.1:41731/"
