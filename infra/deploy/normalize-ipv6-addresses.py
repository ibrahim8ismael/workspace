#!/usr/bin/env python3
import ipaddress
import sys


for raw in sys.stdin:
    value = raw.strip()
    if not value:
        continue
    address = ipaddress.IPv6Address(value)
    if address.ipv4_mapped is None:
        print(address.compressed)
