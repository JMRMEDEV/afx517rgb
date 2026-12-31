@echo off
rem Starts the TUF RGB Control Center and opens it in the default browser.
rem Use Chrome or Edge (they support Web Bluetooth).
py -3 "%~dp0serve.py" %*
