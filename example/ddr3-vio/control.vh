// Included inside top in the isolated DDR3 demonstrator. MIG reset remains inactive.
// The VIO and Debug Hub remain clocked even before MIG calibration.
wire cfg_clk, vio_clk;
STARTUPE2 startup(.CFGMCLK(cfg_clk), .CLK(1'b0), .GSR(1'b0), .GTS(1'b0),
    .KEYCLEARB(1'b1), .PACK(1'b0), .USRCCLKO(1'b0), .USRCCLKTS(1'b1),
    .USRDONEO(1'b1), .USRDONETS(1'b1));
BUFG debug_buffer(.I(cfg_clk), .O(vio_clk));

(* KEEP = "TRUE" *) wire start_test;
(* KEEP = "TRUE" *) wire [7:0] test_tag;
reg [7:0] tag_echo = 0;
(* ASYNC_REG = "TRUE" *) reg [1:0] start_sync = 0;
(* ASYNC_REG = "TRUE" *) reg [1:0] calib_sync = 0, running_sync = 0, error_sync = 0;
reg running = 0;
always @(posedge mem_clk) begin
    start_sync <= {start_sync[0], start_test};
    if (rst) running <= 0;
    else if (start_sync[1] && init_calib_complete) running <= 1;
end
// Latch the start request. Releasing the VIO button must not abort a burst.
wire test_reset = rst || !running;
always @(posedge vio_clk) begin
    calib_sync <= {calib_sync[0], init_calib_complete};
    running_sync <= {running_sync[0], running};
    error_sync <= {error_sync[0], error};
    tag_echo <= test_tag;
end
(* KEEP = "TRUE" *) wire calibrated, test_running, test_error;
assign calibrated = calib_sync[1];
assign test_running = running_sync[1];
assign test_error = error_sync[1];
vio_control u_vio (
    .clk(vio_clk), .probe_in0(calibrated), .probe_in1(test_running),
    .probe_in2(test_error), .probe_in3(tag_echo),
    .probe_out0(start_test), .probe_out1(test_tag)
);

