// zapret-reloaded-web: standalone web dashboard for Zapret-Reloaded.
//
// Usage:
//
//	zapret-reloaded-web serve              run in the foreground
//	zapret-reloaded-web start | stop       run as a background daemon (start also schedules a cron watchdog)
//	zapret-reloaded-web status
//	zapret-reloaded-web passwd USER        set login; password read from stdin
//	zapret-reloaded-web passwd --random USER   generate and print a password
//	zapret-reloaded-web port N             change the listen port
package main

import (
	"bufio"
	"crypto/rand"
	"encoding/hex"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var version = "dev"

const (
	pidFile = "/tmp/zapret-reloaded-web.pid"
	logFile = "/tmp/zapret-reloaded-web.log"
)

var addonDir = "/jffs/addons/zapret-reloaded"

func main() {
	fs := flag.NewFlagSet("zapret-reloaded-web", flag.ExitOnError)
	fs.StringVar(&addonDir, "dir", envOr("ZR_DIR", addonDir), "addon directory")
	args := os.Args[1:]
	// allow flags before the subcommand
	_ = fs.Parse(args)
	args = fs.Args()
	if len(args) == 0 {
		usage()
		os.Exit(1)
	}
	switch args[0] {
	case "serve":
		debug.SetGCPercent(50)
		debug.SetMemoryLimit(32 << 20)
		if err := serve(); err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			os.Exit(1)
		}
	case "start":
		exitOn(daemonStart())
	case "stop":
		exitOn(daemonStop())
	case "restart":
		_ = daemonStop()
		time.Sleep(500 * time.Millisecond)
		exitOn(daemonStart())
	case "status":
		if pid, ok := runningPid(pidFile); ok {
			wc, _ := loadWebConf()
			fmt.Printf("zapret-reloaded-web: running (pid %d) on http://%s:%d\n", pid, listenHost(wc), wc.Port)
		} else {
			fmt.Println("zapret-reloaded-web: stopped")
		}
	case "passwd":
		exitOn(cmdPasswd(args[1:]))
	case "port":
		exitOn(cmdPort(args[1:]))
	case "version":
		fmt.Println(version)
	default:
		usage()
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: zapret-reloaded-web {serve|start|stop|restart|status|passwd [--random] USER|port N|version}")
}

func exitOn(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func runningPid(file string) (int, bool) {
	b, err := os.ReadFile(file)
	if err != nil {
		return 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || pid <= 0 {
		return 0, false
	}
	if syscall.Kill(pid, 0) != nil {
		return pid, false
	}
	return pid, true
}

func selfPath() string {
	p, err := os.Executable()
	if err != nil {
		return os.Args[0]
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

func daemonStart() error {
	if pid, ok := runningPid(pidFile); ok {
		fmt.Printf("already running (pid %d)\n", pid)
		return nil
	}
	if _, err := loadWebConf(); err != nil {
		return fmt.Errorf("no login configured yet, run: %s passwd admin", selfPath())
	}
	lf, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0600)
	if err != nil {
		return err
	}
	defer lf.Close()
	cmd := exec.Command(selfPath(), "-dir", addonDir, "serve")
	cmd.Stdout, cmd.Stderr = lf, lf
	cmd.Dir = "/tmp"
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	_ = os.WriteFile(pidFile, []byte(strconv.Itoa(cmd.Process.Pid)), 0644)
	// watchdog: restart if it ever dies (start is idempotent)
	_ = exec.Command("cru", "a", "zreloadedweb", "*/5 * * * * "+selfPath()+" start >/dev/null 2>&1").Run()
	time.Sleep(700 * time.Millisecond)
	if _, ok := runningPid(pidFile); !ok {
		b, _ := os.ReadFile(logFile)
		return fmt.Errorf("failed to start: %s", strings.TrimSpace(string(b)))
	}
	wc, _ := loadWebConf()
	fmt.Printf("zapret-reloaded-web started on http://%s:%d\n", listenHost(wc), wc.Port)
	return nil
}

func daemonStop() error {
	_ = exec.Command("cru", "d", "zreloadedweb").Run()
	pid, ok := runningPid(pidFile)
	if ok {
		_ = syscall.Kill(pid, syscall.SIGTERM)
		for i := 0; i < 20; i++ {
			if syscall.Kill(pid, 0) != nil {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	os.Remove(pidFile)
	fmt.Println("zapret-reloaded-web stopped")
	return nil
}

func cmdPasswd(args []string) error {
	random := false
	if len(args) > 0 && args[0] == "--random" {
		random, args = true, args[1:]
	}
	if len(args) != 1 || !validUser(args[0]) {
		return fmt.Errorf("usage: passwd [--random] USER (letters, digits, . _ -)")
	}
	var pw string
	if random {
		b := make([]byte, 6)
		_, _ = rand.Read(b)
		pw = hex.EncodeToString(b)
	} else {
		fmt.Fprint(os.Stderr, "new password: ")
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		if err != nil && line == "" {
			return fmt.Errorf("no password given")
		}
		pw = strings.TrimRight(line, "\r\n")
	}
	if len(pw) < 6 {
		return fmt.Errorf("password must be at least 6 characters")
	}
	wc, _ := loadWebConf()
	wc.User = args[0]
	wc.setPassword(pw)
	if err := saveWebConf(wc); err != nil {
		return err
	}
	if random {
		fmt.Printf("login: %s  password: %s\n", wc.User, pw)
	} else {
		fmt.Println("password saved")
	}
	return nil
}

func cmdPort(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("usage: port N")
	}
	n, err := strconv.Atoi(args[0])
	if err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("invalid port")
	}
	wc, err := loadWebConf()
	if err != nil {
		return err
	}
	wc.Port = n
	if err := saveWebConf(wc); err != nil {
		return err
	}
	fmt.Println("port saved, restart zapret-reloaded-web to apply")
	return nil
}
