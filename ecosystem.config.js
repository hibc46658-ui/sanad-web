module.exports = {
  apps: [
    {
      name: "sanad-server",
      script: "./server.js",
      cwd: "C:\\Users\\96654\\Desktop\\sanad-web\\server"
    },
    {
      name: "sanad-web",
      script: process.env.APPDATA + "\\npm\\node_modules\\http-server\\bin\\http-server",
      args: "C:\\Users\\96654\\Desktop\\sanad-web -p 5501 -a 0.0.0.0"
    }
  ]
};
