# Sharing the GL-X3000 (Spitz AX) GPS on the local network

Goal: the router's built-in GPS (inside its Quectel RM520N 5G modem) reports the RV's position to
other devices on the RV network, using **gpsd** on port 2947. The weather app's local helper
then reads it, so a laptop without GPS still knows where the RV is.

This is **not an official GL.iNet feature**. It follows the community guide and a March 2026
GL.iNet staff reply in the same thread:
<https://forum.gl-inet.com/t/howto-gl-x3000-gps-configuration-guide/30260>

Known issues reported by users: the GPS occasionally stops until the router is unplugged for
~10 seconds (a reboot isn't enough), and firmware updates have required redoing these steps.

## Before you start

- **Antennas:** GPS comes in on antenna port 3 (**DIV/GNSS**). Keep the normal 5G antenna on it.
  Don't swap it for a GPS-only antenna, since 5G uses all four ports.
- **First fix** can take several minutes, longer inside the RV.

## Step 1: turn on the modem's GPS (admin web page)

In the router's admin page (http://192.168.8.1), go to **INTERNET**, find the **Cellular** card,
click the **three-dot (⋮) menu** at its top right and choose **Modem AT Command**.
(Older firmware: a **tool/gear button** at the top right of the Cellular card opens Modem
Management, which has an **AT Command** section.) Send these two commands, one at a time:

```
AT+QGPSCFG="autogps",1
AT+QGPS=1
```

- The first makes GPS start automatically every time the router boots.
- The second starts it now. A reply of `+CME ERROR: 504` means it's already running, which is fine.

## Step 2: log in to the router over SSH

In PowerShell on the laptop:

```
ssh root@192.168.8.1
```

The password is the router's admin-page password. (The first time, type `yes` to trust the router.)

## Step 3: install and configure gpsd (on the router)

Paste these one block at a time at the router's prompt:

```
opkg update && opkg install gpsd
```

```
uci set gpsd.core.enabled='1'
uci set gpsd.core.listen_globally='1'
uci set gpsd.core.device='/dev/mhi_LOOPBACK'
uci commit gpsd
```

```
/etc/init.d/gpsd start
/etc/init.d/gpsd enable
```

What these do:
- `opkg install gpsd`: installs gpsd (needs internet).
- `uci set ...`: settings. `device` is where the modem streams its GPS data; `listen_globally`
  lets other devices on the RV network ask for the position (the router's firewall still blocks
  the internet side).
- `uci commit`: saves the settings.
- `start` / `enable`: runs gpsd now, and on every boot.

## Step 4: check it on the router

```
netstat -anp | grep 2947
```

You should see `0.0.0.0:2947` and `:::2947` with `LISTEN`.

To watch the raw GPS data (press Ctrl+C to stop):

```
cat /dev/mhi_LOOPBACK
```

Lines starting with `$GPGGA` or `$GNGGA` that contain numbers (not just commas) mean it has a fix.

Type `exit` to leave the router.

## Undo

```
/etc/init.d/gpsd stop
/etc/init.d/gpsd disable
```

and in the AT Command tool: `AT+QGPSEND` and `AT+QGPSCFG="autogps",0`.
